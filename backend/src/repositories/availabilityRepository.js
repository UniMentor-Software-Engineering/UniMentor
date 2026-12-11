// Data access for availability slots (CU-04, CU-05, CU-07): a tutor publishes, blocks and
// lists slots, and students see the bookable ones. Booking and cancelling a slot belong to
// appointmentRepository, because they change an appointment and its slot in one transaction.
// Split from appointmentRepository.js in Phase 3 (section 5.3, warning 2).
const db = require('../config/db');
const AppError = require('../utils/AppError');
const { BOOKING_NOTICE_SQL } = require('../config/businessRules');

// Find an availability slot by its ID
async function findSlotById(slotId) {
  const query = `
    SELECT
      id,
      tutor_id,
      time_range,
      status
    FROM availability_slots
    WHERE id = $1
  `;

  const { rows } = await db.query(query, [slotId]);

  return rows[0] || null;
}


// CU-04: Check whether a tutor can publish availability slots
async function canTutorPublishSlots(tutorId) {
  const { rows } = await db.query(`
    SELECT EXISTS (
      SELECT 1
      FROM users u
      JOIN tutor_profiles tp ON tp.user_id = u.id
      WHERE u.id = $1
        AND u.role = 'TUTOR'
        AND u.status = 'ACTIVE'
        AND EXISTS (
          SELECT 1
          FROM tutor_subjects ts
          WHERE ts.tutor_id = u.id
        )
    ) AS can_publish
  `, [tutorId]);

  return rows[0].can_publish;
}


// CU-04: Publish valid availability slots for a tutor
async function publishAvailabilitySlots(tutorId, slots) {
  const published = [];
  const skipped = [];

  for (const slot of slots) {
    // Reject slots that start in the past
    if (new Date(slot.startTime).getTime() <= Date.now()) {
      skipped.push({
        ...slot,
        reason: 'PAST_SLOT'
      });
      continue;
    }

    try {
      // Insert the slot if it does not overlap existing availability. One at a time, so each
      // overlap is reported for its own slot (CU-04 A1); a request holds at most a few hours.
      // eslint-disable-next-line no-await-in-loop -- sequential by design
      const { rows } = await db.query(`
        INSERT INTO availability_slots (
          tutor_id,
          time_range,
          status
        )
        VALUES (
          $1,
          tstzrange($2::timestamptz, $3::timestamptz, '[)'),
          'AVAILABLE'
        )
        RETURNING id, tutor_id, time_range, status
      `, [
        tutorId,
        slot.startTime,
        slot.endTime
      ]);

      published.push(rows[0]);

    } catch (error) {
      // PostgreSQL exclusion violation: overlapping availability
      if (error.code === '23P01') {
        skipped.push({
          ...slot,
          reason: 'OVERLAPPING_SLOT'
        });
      } else {
        throw error;
      }
    }
  }

  return {
    published,
    skipped
  };
}


// CU-05: Block an available slot owned by the authenticated tutor
async function blockAvailabilitySlot(slotId, tutorId) {
  return await db.withTransaction(async (client) => {

    // Lock the slot to prevent concurrent booking or modification
    const { rows } = await client.query(`
      SELECT id, tutor_id, status
      FROM availability_slots
      WHERE id = $1
      FOR UPDATE
    `, [slotId]);

    const slot = rows[0];

    // Check whether the slot exists
    if (!slot) {
      throw new AppError(404, 'Slot not found', 'SLOT_NOT_FOUND');
    }

    // Verify that the slot belongs to the tutor
    if (slot.tutor_id !== tutorId) {
      throw new AppError(403, 'You do not own this slot', 'FORBIDDEN');
    }

    // Prevent removing an already booked slot
    if (slot.status === 'BOOKED') {
      throw new AppError(
        409,
        'This slot has just been booked. Please cancel it from your appointments dashboard.',
        'SLOT_ALREADY_BOOKED'
      );
    }

    // Only available slots can be blocked
    if (slot.status !== 'AVAILABLE') {
      throw new AppError(
        409,
        'Slot is not available for removal',
        'INVALID_SLOT_STATUS'
      );
    }

    // Mark the slot as unavailable
    const result = await client.query(`
      UPDATE availability_slots
      SET status = 'UNAVAILABLE'
      WHERE id = $1
      RETURNING id, tutor_id, status
    `, [slotId]);

    return result.rows[0];
  });
}


// CU-07: Find a tutor's available slots with at least 2 hours advance notice
async function findAvailableSlotsByTutor(tutorId) {
  const { rows } = await db.query(`
    SELECT
      id,
      tutor_id,
      lower(time_range) AS start_time,
      upper(time_range) AS end_time,
      status
    FROM availability_slots
    WHERE tutor_id = $1
      AND status = 'AVAILABLE'
      AND lower(time_range) > CURRENT_TIMESTAMP + ${BOOKING_NOTICE_SQL}
    ORDER BY lower(time_range) ASC
  `, [tutorId]);

  return rows;
}


// CU-04 / CU-05: a tutor's own slots in a time window, in every status,
// for the availability management calendar.
async function findSlotsByTutorInRange(tutorId, from, to) {
  const { rows } = await db.query(`
    SELECT
      sl.id,
      lower(sl.time_range) AS start_time,
      upper(sl.time_range) AS end_time,
      sl.status,
      st.first_name AS student_first_name,
      st.last_name AS student_last_name
    FROM availability_slots sl
    LEFT JOIN appointments a
      ON a.slot_id = sl.id AND a.status <> 'CANCELLED'
    LEFT JOIN users st ON st.id = a.student_id
    WHERE sl.tutor_id = $1
      AND sl.time_range && tstzrange($2::timestamptz, $3::timestamptz, '[)')
    ORDER BY lower(sl.time_range) ASC
  `, [tutorId, from, to]);

  return rows;
}

module.exports = {
  findSlotById,
  canTutorPublishSlots,
  publishAvailabilitySlots,
  blockAvailabilitySlot,
  findAvailableSlotsByTutor,
  findSlotsByTutorInRange,
};
