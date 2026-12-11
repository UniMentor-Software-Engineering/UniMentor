
const db = require('../config/db');
const AppError = require('../utils/AppError');
const {
  BOOKING_NOTICE_HOURS,
  BOOKING_NOTICE_SQL,
  LATE_CANCELLATION_SQL,
  MAX_ACTIVE_APPOINTMENTS,
  REMINDER_WINDOW_SQL,
} = require('../config/businessRules');


 // CU-08: Create a booking in one transaction. Each step below is one query; the order matters:
// locks first (student, then slot), then the checks, then the writes.
async function createBooking(slotId, studentId, studentInquiry = null, sessionType = 'STANDARD') {
  return await db.withTransaction(async (client) => {
    await lockStudent(client, studentId);
    const slot = await lockBookableSlot(client, slotId);
    await requireBookingQuota(client, studentId);
    const appointment = await insertAppointment(client, slot, { studentId, studentInquiry, sessionType });
    await setSlotStatus(client, slot.id, 'BOOKED');
    return appointment;
  });
}

// Locks the student row, so two parallel bookings of the same student are serialized and
// cannot both pass the quota check (BR-CONF-04).
async function lockStudent(client, studentId) {
  await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [studentId]);
}

// Locks the slot (NFR-03) and checks that it can still be booked: it exists, nobody took it
// first (CU-08 A1) and it starts at least 2 hours from now (CU-08 A3, BR-CONF-01).
async function lockBookableSlot(client, slotId) {
  const { rows } = await client.query(`
    SELECT
      id, tutor_id, time_range, status,
      lower(time_range) > CURRENT_TIMESTAMP + ${BOOKING_NOTICE_SQL} AS can_book
    FROM availability_slots
    WHERE id = $1
    FOR UPDATE
  `, [slotId]);
  const slot = rows[0];

  if (!slot) {
    throw new AppError(404, 'Slot not found', 'SLOT_NOT_FOUND');
  }
  if (slot.status !== 'AVAILABLE') {
    throw new AppError(409, 'This time slot has just been reserved by another student.', 'SLOT_UNAVAILABLE');
  }
  if (!slot.can_book) {
    throw new AppError(409, `Reservations require at least ${BOOKING_NOTICE_HOURS} hours advance notice.`, 'BOOKING_TOO_LATE');
  }
  return slot;
}

// CU-08 A2 / BR-CONF-04: at most 3 active (upcoming, confirmed) appointments per student.
async function requireBookingQuota(client, studentId) {
  const { rows } = await client.query(`
    SELECT COUNT(*)::int AS active
    FROM appointments
    WHERE student_id = $1
      AND status = 'CONFIRMED'
      AND upper(time_range) > CURRENT_TIMESTAMP
  `, [studentId]);

  if (rows[0].active >= MAX_ACTIVE_APPOINTMENTS) {
    throw new AppError(
      400,
      `You have reached the maximum limit of ${MAX_ACTIVE_APPOINTMENTS} active appointments.`,
      'BOOKING_LIMIT_REACHED'
    );
  }
}

// Inserts the appointment. The exclusion constraint no_student_appointment_overlap rejects a
// second session of the same student at the same time (BR-CONF-05, SQLSTATE 23P01).
async function insertAppointment(client, slot, { studentId, studentInquiry, sessionType }) {
  try {
    const { rows } = await client.query(`
      INSERT INTO appointments (
        slot_id, tutor_id, student_id,
        time_range, student_inquiry, session_type
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [slot.id, slot.tutor_id, studentId, slot.time_range, studentInquiry, sessionType]);
    return rows[0];
  } catch (error) {
    if (error.code === '23P01') {
      throw new AppError(409, 'You already have another session booked at this time.', 'STUDENT_OVERLAP');
    }
    throw error;
  }
}

async function setSlotStatus(client, slotId, status) {
  await client.query('UPDATE availability_slots SET status = $2 WHERE id = $1', [slotId, status]);
}


 // Find an appointment by its ID
async function findAppointmentById(appointmentId) {
  const { rows } = await db.query(`
    SELECT
      id,
      slot_id,
      tutor_id,
      student_id,
      time_range,
      status
    FROM appointments
    WHERE id = $1
  `, [appointmentId]);

  return rows[0] || null;
}


 // CU-09: Cancel an appointment in one transaction.
async function cancelAppointment(appointmentId, userId, reason = null) {
  return await db.withTransaction(async (client) => {
    const appointment = await lockCancellableAppointment(client, appointmentId, userId);
    const cancelled = await markCancelled(client, appointment, { userId, reason });

    if (appointment.is_late) {
      await recordLateCancellation(client, userId);
    }
    // CU-09 A1: a late cancellation keeps the slot closed, to avoid sudden scheduling gaps;
    // otherwise the slot can be booked again.
    await setSlotStatus(client, appointment.slot_id, appointment.is_late ? 'UNAVAILABLE' : 'AVAILABLE');
    return cancelled;
  });
}

// Locks the appointment against concurrent changes and checks that this user may cancel it
// now. The times are compared in the database, with the same clock as the booking checks.
async function lockCancellableAppointment(client, appointmentId, userId) {
  const { rows } = await client.query(`
    SELECT
      id, slot_id, tutor_id, student_id, time_range, status,
      lower(time_range) <= CURRENT_TIMESTAMP AS has_started,
      lower(time_range) < CURRENT_TIMESTAMP + ${LATE_CANCELLATION_SQL} AS is_late
    FROM appointments
    WHERE id = $1
    FOR UPDATE
  `, [appointmentId]);
  const appointment = rows[0];

  if (!appointment) {
    throw new AppError(404, 'Appointment not found', 'APPOINTMENT_NOT_FOUND');
  }
  if (appointment.student_id !== userId && appointment.tutor_id !== userId) {
    throw new AppError(403, 'Not authorized to cancel this appointment', 'FORBIDDEN');
  }
  if (appointment.status !== 'CONFIRMED') {
    throw new AppError(409, 'Appointment cannot be cancelled', 'INVALID_STATUS');
  }
  if (appointment.has_started) {
    throw new AppError(409, 'This session has already started and cannot be cancelled', 'SESSION_STARTED');
  }
  return appointment;
}

// BR-CONF-02: is_late_cancellation is set when less than 4 hours remain.
async function markCancelled(client, appointment, { userId, reason }) {
  const { rows } = await client.query(`
    UPDATE appointments
    SET status = 'CANCELLED',
        is_late_cancellation = $2,
        cancelled_by = $3,
        cancelled_at = CURRENT_TIMESTAMP,
        cancellation_reason = $4
    WHERE id = $1
    RETURNING *
  `, [appointment.id, appointment.is_late, userId, reason]);
  return rows[0];
}

// BR-CONF-02: late cancellations are flagged on the profile of the user who cancelled.
async function recordLateCancellation(client, userId) {
  await client.query(
    'UPDATE users SET late_cancellation_count = late_cancellation_count + 1 WHERE id = $1',
    [userId]
  );
}


 // CU-09 / CU-08 step 9: appointments of a student or tutor for their dashboard.
// scope 'upcoming' = confirmed sessions that have not ended; 'past' = everything else.
// The meeting link is only returned to participants of a confirmed session.
async function findAppointmentsForUser(userId, scope) {
  const upcoming = scope === 'upcoming';
  const { rows } = await db.query(`
    SELECT
      a.id,
      a.status,
      a.session_type,
      lower(a.time_range) AS start_time,
      upper(a.time_range) AS end_time,
      a.student_inquiry,
      a.is_late_cancellation,
      a.cancellation_reason,
      a.cancelled_at,
      a.tutor_notes,
      a.student_rating,
      a.student_feedback,
      (a.status = 'COMPLETED') AS can_review,
      (a.cancelled_by IS NOT DISTINCT FROM $1::uuid) AS cancelled_by_me,
      CASE WHEN a.student_id = $1 THEN 'STUDENT' ELSE 'TUTOR' END AS my_role,
      t.id AS tutor_id,
      t.first_name AS tutor_first_name,
      t.last_name AS tutor_last_name,
      s.id AS student_id,
      s.first_name AS student_first_name,
      s.last_name AS student_last_name,
      CASE WHEN a.status = 'CONFIRMED' THEN tp.meeting_url END AS meeting_url
    FROM appointments a
    JOIN users t ON t.id = a.tutor_id
    JOIN users s ON s.id = a.student_id
    LEFT JOIN tutor_profiles tp ON tp.user_id = a.tutor_id
    WHERE (a.student_id = $1 OR a.tutor_id = $1)
      AND (
        ($2 AND a.status = 'CONFIRMED' AND upper(a.time_range) > CURRENT_TIMESTAMP)
        OR
        (NOT $2 AND (a.status <> 'CONFIRMED' OR upper(a.time_range) <= CURRENT_TIMESTAMP))
      )
    ORDER BY
      CASE WHEN $2 THEN lower(a.time_range) END ASC,
      CASE WHEN NOT $2 THEN lower(a.time_range) END DESC
    LIMIT 100
  `, [userId, upcoming]);

  return rows;
}


 // ---------- P5: notifications, reminders (CU-10), history (CU-11), notes and rating (CU-12) ----------

const DETAILS_SELECT = `
  SELECT
    a.id,
    a.status,
    a.session_type,
    lower(a.time_range) AS start_time,
    upper(a.time_range) AS end_time,
    a.student_inquiry,
    a.cancellation_reason,
    a.cancelled_by,
    a.is_late_cancellation,
    tp.meeting_url,
    json_build_object('id', s.id, 'email', s.email, 'first_name', s.first_name, 'last_name', s.last_name) AS student,
    json_build_object('id', t.id, 'email', t.email, 'first_name', t.first_name, 'last_name', t.last_name) AS tutor
  FROM appointments a
  JOIN users s ON s.id = a.student_id
  JOIN users t ON t.id = a.tutor_id
  LEFT JOIN tutor_profiles tp ON tp.user_id = a.tutor_id
`;

// Everything an email needs about some appointments: both participants and the meeting link.
async function findAppointmentDetails(appointmentIds) {
  if (!appointmentIds || appointmentIds.length === 0) {
    return [];
  }
  const { rows } = await db.query(`${DETAILS_SELECT} WHERE a.id = ANY($1::uuid[])`, [appointmentIds]);
  return rows;
}

// CU-11 business rule: a confirmed session whose end has passed becomes COMPLETED.
// Run by the scheduler and before the dashboard is read.
async function completeFinishedAppointments() {
  const { rowCount } = await db.query(`
    UPDATE appointments
    SET status = 'COMPLETED'
    WHERE status = 'CONFIRMED'
      AND upper(time_range) <= CURRENT_TIMESTAMP
  `);
  return rowCount;
}

// CU-10 step 1: confirmed sessions starting within the next 24 hours without a reminder.
// Sessions booked less than 24 hours ahead are picked up by the next cycle.
async function findPendingReminders(limit = 100) {
  const { rows } = await db.query(`
    ${DETAILS_SELECT}
    WHERE a.status = 'CONFIRMED'
      AND NOT a.reminder_sent
      AND lower(a.time_range) > CURRENT_TIMESTAMP
      AND lower(a.time_range) <= CURRENT_TIMESTAMP + ${REMINDER_WINDOW_SQL}
    ORDER BY lower(a.time_range) ASC
    LIMIT $1
  `, [limit]);
  return rows;
}

// CU-10 step 4: only after the provider accepted both messages.
async function markReminderSent(appointmentId) {
  const { rowCount } = await db.query(`
    UPDATE appointments
    SET reminder_sent = TRUE
    WHERE id = $1 AND NOT reminder_sent
  `, [appointmentId]);
  return rowCount === 1;
}

const NOT_FINISHED_MESSAGE = 'Ratings and notes are accessible only after session completion.';

// Locks the appointment and checks the CU-12 preconditions for the given participant.
async function lockCompletedAppointment(client, appointmentId, userId, role) {
  const { rows } = await client.query(`
    SELECT
      id, student_id, tutor_id, status, student_rating,
      upper(time_range) <= CURRENT_TIMESTAMP AS has_ended
    FROM appointments
    WHERE id = $1
    FOR UPDATE
  `, [appointmentId]);
  const appointment = rows[0];

  if (!appointment) {
    throw new AppError(404, 'Appointment not found', 'APPOINTMENT_NOT_FOUND');
  }
  const participant = role === 'TUTOR' ? appointment.tutor_id : appointment.student_id;
  if (participant !== userId) {
    throw new AppError(403, 'Not authorized to review this appointment', 'FORBIDDEN');
  }
  if (appointment.status === 'CANCELLED') {
    throw new AppError(409, 'Cancelled sessions cannot be reviewed', 'INVALID_STATUS');
  }
  // CU-12 A1: premature feedback attempt
  if (!appointment.has_ended) {
    throw new AppError(409, NOT_FINISHED_MESSAGE, 'SESSION_NOT_COMPLETED');
  }
  return appointment;
}

// CU-12 step 2: the tutor's private notes (can be edited later).
async function saveTutorNotes(appointmentId, tutorId, notes) {
  return await db.withTransaction(async (client) => {
    await lockCompletedAppointment(client, appointmentId, tutorId, 'TUTOR');
    const { rows } = await client.query(`
      UPDATE appointments
      SET tutor_notes = $2,
          status = 'COMPLETED'
      WHERE id = $1
      RETURNING id, status, tutor_notes
    `, [appointmentId, notes]);
    return rows[0];
  });
}

// CU-12 step 3: the student's rating (1-5) and optional feedback, only once.
async function submitStudentReview(appointmentId, studentId, rating, feedback) {
  return await db.withTransaction(async (client) => {
    const appointment = await lockCompletedAppointment(client, appointmentId, studentId, 'STUDENT');
    if (appointment.student_rating !== null) {
      throw new AppError(409, 'You have already rated this session', 'ALREADY_RATED');
    }
    const { rows } = await client.query(`
      UPDATE appointments
      SET student_rating = $2,
          student_feedback = $3,
          status = 'COMPLETED'
      WHERE id = $1
      RETURNING id, status, student_rating, student_feedback
    `, [appointmentId, rating, feedback]);
    return rows[0];
  });
}


module.exports = {
  createBooking,
  findAppointmentById,
  cancelAppointment,
  findAppointmentsForUser,
  MAX_ACTIVE_APPOINTMENTS,
  findAppointmentDetails,
  completeFinishedAppointments,
  findPendingReminders,
  markReminderSent,
  saveTutorNotes,
  submitStudentReview,
  NOT_FINISHED_MESSAGE
};
