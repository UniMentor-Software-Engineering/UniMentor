
const appointmentRepository = require('../repositories/appointmentRepository');
const availabilityRepository = require('../repositories/availabilityRepository');
const AppError = require('../utils/AppError');
const { isUuid } = require('../utils/validators');
const tutorRepository = require('../repositories/tutorRepository');
const notifications = require('../notifications');
const { RATING_MIN, RATING_MAX, SESSION_MS, MS_PER_HOUR } = require('../config/businessRules');

// Sends an email about one appointment after the COMMIT, in the background (section 4.3.3):
// the response does not wait for the provider, and a failure is only logged.
function notifyAbout(label, appointmentId, send) {
  return notifications.notifyInBackground(label, async () => {
    const rows = await appointmentRepository.findAppointmentDetails([appointmentId]);
    const details = rows && rows[0];
    if (details) {
      await send(details);
    }
  });
}

// CU-08 step 2: session types the student can choose (migration 003)
const SESSION_TYPES = ['QUICK_CHECK', 'STANDARD', 'DEEP_DIVE'];
const DEFAULT_SESSION_TYPE = 'STANDARD';
const MAX_INQUIRY_LENGTH = 1000;
const MAX_REASON_LENGTH = 500; // appointments.cancellation_reason is VARCHAR(500)

// Optional free text (inquiry, cancellation reason, feedback): trimmed, and an empty text is
// stored as NULL. Throws a 400 with `code` when it is not text or is longer than `max`.
function optionalText(value, { max, code, notText, tooLong = notText }) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new AppError(400, notText, code);
  }
  const clean = value.trim();
  if (clean.length > max) {
    throw new AppError(400, tooLong, code);
  }
  return clean || null;
}

// CU-08 step 2: a missing session type means a standard session.
function normalizeSessionType(sessionType) {
  const type = sessionType ?? DEFAULT_SESSION_TYPE;
  if (!SESSION_TYPES.includes(type)) {
    throw new AppError(400, 'Invalid session type', 'INVALID_SESSION_TYPE');
  }
  return type;
}

// CU-08 precondition 2: fails fast, before opening the transaction, when the slot is gone
// or taken. The repository checks it again under lock (A1).
async function requireAvailableSlot(slotId) {
  const slot = await availabilityRepository.findSlotById(slotId);
  if (!slot) {
    throw new AppError(404, 'Slot not found', 'SLOT_NOT_FOUND');
  }
  if (slot.status !== 'AVAILABLE') {
    throw new AppError(409, 'This time slot has just been reserved by another student.', 'SLOT_UNAVAILABLE');
  }
}

// CU-08: Create a new appointment for a student
async function createBooking(studentId, slotId, studentInquiry = null, sessionType = DEFAULT_SESSION_TYPE) {
  if (!isUuid(studentId) || !isUuid(slotId)) {
    throw new AppError(400, 'Invalid student or slot ID', 'INVALID_ID');
  }
  const inquiry = optionalText(studentInquiry, {
    max: MAX_INQUIRY_LENGTH, code: 'INVALID_INQUIRY', notText: 'Invalid student inquiry',
  });
  const type = normalizeSessionType(sessionType);
  await requireAvailableSlot(slotId);

  // The repository re-checks the slot, the 2-hour notice and the 3-booking quota under lock.
  const appointment = await appointmentRepository.createBooking(slotId, studentId, inquiry, type);

  // CU-08 step 8: confirmation emails with the meeting link, after the COMMIT
  notifyAbout('booking confirmation', appointment.id,
    (details) => notifications.sendBookingConfirmation(details));

  return appointment;
}


 // CU-09: Cancel a confirmed tutoring appointment
async function cancelAppointment(userId, appointmentId, reason = null) {

  // Validate the appointment ID
  if (!isUuid(appointmentId)) {
    throw new AppError(400, 'Invalid appointment ID', 'INVALID_ID');
  }

  // Validate the authenticated user ID
  if (!isUuid(userId)) {
    throw new AppError(400, 'Invalid user ID', 'INVALID_ID');
  }

  // CU-09 step 3: optional cancellation reason (migration 005)
  const cleanReason = optionalText(reason, {
    max: MAX_REASON_LENGTH,
    code: 'INVALID_REASON',
    notText: 'Invalid cancellation reason',
    tooLong: `The cancellation reason must be ${MAX_REASON_LENGTH} characters or fewer`,
  });

  // Delegate the cancellation to the repository
  // The repository checks authorization, status and cancellation timing
  const appointment = await appointmentRepository.cancelAppointment(
    appointmentId,
    userId,
    cleanReason
  );

  // CU-09 step 6: cancellation notices to both users, after the COMMIT
  notifyAbout('cancellation notice', appointment.id,
    (details) => notifications.sendCancellationNotice(details));

  return appointment;
}


 // CU-11: the signed-in user's appointments for the dashboard.
// Without a scope it returns both lists, { upcoming, history } (CU-11 step 3);
// with scope=upcoming|past it returns just that list.
async function listMyAppointments(userId, scope) {
  if (!isUuid(userId)) {
    throw new AppError(400, 'Invalid user ID', 'INVALID_ID');
  }
  if (scope !== undefined && !['upcoming', 'past'].includes(scope)) {
    throw new AppError(400, 'scope must be "upcoming" or "past"', 'INVALID_SCOPE');
  }

  // CU-11 business rule: sessions that have ended move to the history as COMPLETED.
  // The scheduler does it every 10 minutes; doing it here too keeps the dashboard right
  // when the scheduler has not run (e.g. the free Render instance was asleep).
  await appointmentRepository.completeFinishedAppointments();

  if (scope) {
    return await appointmentRepository.findAppointmentsForUser(userId, scope);
  }
  const [upcoming, history] = await Promise.all([
    appointmentRepository.findAppointmentsForUser(userId, 'upcoming'),
    appointmentRepository.findAppointmentsForUser(userId, 'past'),
  ]);
  return { upcoming, history };
}


 // CU-12 step 2: the tutor's notes on a completed session
const MAX_NOTES = 2000;

async function saveTutorNotes(tutorId, appointmentId, notes) {
  if (!isUuid(tutorId) || !isUuid(appointmentId)) {
    throw new AppError(400, 'Invalid appointment ID', 'INVALID_ID');
  }
  if (typeof notes !== 'string') {
    throw new AppError(400, 'Notes must be text', 'INVALID_NOTES');
  }
  const clean = notes.trim();
  if (clean.length > MAX_NOTES) {
    throw new AppError(400, `Notes must be ${MAX_NOTES} characters or fewer`, 'INVALID_NOTES');
  }
  return await appointmentRepository.saveTutorNotes(appointmentId, tutorId, clean || null);
}


 // CU-12 step 3: the student's rating (1-5 stars, once) and optional feedback
const MAX_FEEDBACK = 1000;

async function submitReview(studentId, appointmentId, rating, feedback) {
  if (!isUuid(studentId) || !isUuid(appointmentId)) {
    throw new AppError(400, 'Invalid appointment ID', 'INVALID_ID');
  }
  if (!Number.isInteger(rating) || rating < RATING_MIN || rating > RATING_MAX) {
    throw new AppError(400, `The rating must be a whole number from ${RATING_MIN} to ${RATING_MAX}`, 'INVALID_RATING');
  }
  const clean = optionalText(feedback, {
    max: MAX_FEEDBACK,
    code: 'INVALID_FEEDBACK',
    notText: 'Feedback must be text',
    tooLong: `Feedback must be ${MAX_FEEDBACK} characters or fewer`,
  });
  return await appointmentRepository.submitStudentReview(appointmentId, studentId, rating, clean);
}


 // CU-04 / CU-05: a tutor's own slots for the availability calendar (max. 31 days per request)
const MAX_RANGE_DAYS = 31;
const MAX_RANGE_MS = MAX_RANGE_DAYS * 24 * MS_PER_HOUR;

async function listMySlots(tutorId, from, to) {
  if (!isUuid(tutorId)) {
    throw new AppError(400, 'Invalid tutor ID', 'INVALID_ID');
  }
  const start = new Date(from);
  const end = new Date(to);
  if (
    typeof from !== 'string' || typeof to !== 'string' ||
    Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ||
    start >= end || end.getTime() - start.getTime() > MAX_RANGE_MS
  ) {
    throw new AppError(400, `from and to must be valid dates, at most ${MAX_RANGE_DAYS} days apart`, 'INVALID_INTERVAL');
  }
  return await availabilityRepository.findSlotsByTutorInRange(
    tutorId,
    start.toISOString(),
    end.toISOString()
  );
}


 // CU-04: Split a time interval into 60-minute slots
function splitIntoHourlySlots(startTime, endTime) {
  const start = new Date(startTime);
  const end = new Date(endTime);

  // Validate the dates
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    start >= end
  ) {
    throw new AppError(400, 'Invalid time interval', 'INVALID_INTERVAL');
  }

  // Ensure the interval contains complete 60-minute blocks
  const duration = end.getTime() - start.getTime();
  const oneHour = SESSION_MS; // BR-CONF-03

  if (duration % oneHour !== 0) {
    throw new AppError(
      400,
      'Time interval must contain complete 60-minute blocks',
      'INVALID_DURATION'
    );
  }

  const slots = [];

  // Generate consecutive 60-minute slots
  for (let current = start.getTime(); current < end.getTime(); current += oneHour) {
    slots.push({
      startTime: new Date(current).toISOString(),
      endTime: new Date(current + oneHour).toISOString()
    });
  }

  return slots;
}


 // CU-04: Publish availability slots for an authenticated tutor
async function publishAvailability(tutorId, startTime, endTime) {

  // Validate the tutor ID
  if (!isUuid(tutorId)) {
    throw new AppError(400, 'Invalid tutor ID', 'INVALID_ID');
  }

  // Check whether the tutor has an active profile and linked subjects
  const canPublish = await availabilityRepository.canTutorPublishSlots(tutorId);

  if (!canPublish) {
    throw new AppError(
      403,
      'Tutor must have an active profile and at least one subject',
      'TUTOR_NOT_ELIGIBLE'
    );
  }

  // Divide the selected interval into 60-minute slots
  const slots = splitIntoHourlySlots(startTime, endTime);

  // Publish valid slots and skip overlapping or past slots
  return await availabilityRepository.publishAvailabilitySlots(
    tutorId,
    slots
  );
}


 // CU-05: Block an availability slot owned by a tutor
async function blockAvailabilitySlot(tutorId, slotId) {

  // Validate the tutor ID
  if (!isUuid(tutorId)) {
    throw new AppError(400, 'Invalid tutor ID', 'INVALID_ID');
  }

  // Validate the slot ID
  if (!isUuid(slotId)) {
    throw new AppError(400, 'Invalid slot ID', 'INVALID_ID');
  }

  // Block the slot through the repository
  return await availabilityRepository.blockAvailabilitySlot(
    slotId,
    tutorId
  );
}


 // CU-07: Retrieve the available slots of an active tutor
async function getTutorAvailability(tutorId) {

  // Validate the tutor ID
  if (!isUuid(tutorId)) {
    throw new AppError(400, 'Invalid tutor ID', 'INVALID_ID');
  }

  // Verify that the tutor exists and is active
  const tutor = await tutorRepository.findTutorById(tutorId);

  if (!tutor) {
    throw new AppError(404, 'Tutor not found', 'TUTOR_NOT_FOUND');
  }

  // Retrieve available slots with more than 2 hours advance notice
  return await availabilityRepository.findAvailableSlotsByTutor(tutorId);
}

module.exports = {
  createBooking,
  cancelAppointment,
  splitIntoHourlySlots,
  publishAvailability,
  blockAvailabilitySlot,
  getTutorAvailability,
  listMyAppointments,
  listMySlots,
  saveTutorNotes,
  submitReview,
  SESSION_TYPES
};
