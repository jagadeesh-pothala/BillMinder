const functions = require('firebase-functions');
const admin = require('firebase-admin');
const twilio = require('twilio');
require('dotenv').config({ path: '../.env' }); // 1. Loads Twilio creds from .env using dotenv

// Initialize db (admin.initializeApp() is assumed to be called in index.js)
const db = admin.firestore();

function parseDueDate(rawDueDate) {
  if (!rawDueDate) return null;

  // Firestore Timestamp object
  if (typeof rawDueDate.toDate === 'function') {
    return rawDueDate.toDate();
  }

  // Already a JS Date
  if (rawDueDate instanceof Date) {
    return rawDueDate;
  }

  // String or number (ISO string, epoch ms, etc.)
  if (typeof rawDueDate === 'string' || typeof rawDueDate === 'number') {
    const parsed = new Date(rawDueDate);
    if (!isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return null;
}

// 13. Export this scheduled function as dailyBillReminders
exports.dailyBillReminders = functions.pubsub.schedule('every day 09:00')
  .timeZone('Asia/Kolkata')
  .onRun(async (context) => {
    // 1. Loads Twilio creds from .env using dotenv
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioPhoneNumber = process.env.TWILIO_PHONE_NUMBER;

    if (!accountSid || !authToken || !twilioPhoneNumber) {
      console.warn('Twilio credentials missing in environment variables.');
      return null;
    }

    // 2. Initializes Twilio client
    const client = twilio(accountSid, authToken);

    let totalBillsChecked = 0;
    let totalSmsSent = 0;
    let totalErrors = 0;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    try {
      // 3. Queries ALL documents in users collection
      const usersSnapshot = await db.collection('users').get();

      for (const userDoc of usersSnapshot.docs) {
        // 11. Wrap each user's processing in try/catch so one failure doesn't stop the whole batch.
        try {
          const user = userDoc.data();

          // 9. Skip user entirely if they don't have a valid phoneNumber field, log a warning instead of crashing.
          if (!user.phoneNumber) {
            console.warn(`User ${userDoc.id} skipped: No valid phoneNumber field.`);
            continue;
          }

          // 4. For each user, queries their bills subcollection.
          const billsSnapshot = await db.collection(`users/${userDoc.id}/bills`).get();

          for (const billDoc of billsSnapshot.docs) {
            try {
              const bill = billDoc.data();

              if (!bill.dueDate) continue;

              const dueDate = parseDueDate(bill.dueDate);
              if (!dueDate) {
                console.warn(`Bill ${billDoc.id} for user ${userDoc.id} skipped: invalid or unparseable dueDate.`);
                continue;
              }

              totalBillsChecked++;

              // 5. For each bill, calculate daysLeft = Math.ceil((dueDate - today) / (1000*60*60*24))
              dueDate.setHours(0, 0, 0, 0);

              const diffMs = dueDate.getTime() - today.getTime();
              const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

              // 6. Map daysLeft to correct SMS template using this exact table
              let smsType = null;
              let messageBody = null;
              let reminderSentKey = null;

              const billName = bill.billName || 'Unknown';
              const amount = bill.amount || 0;
              const dueDateStr = dueDate.toLocaleDateString();

              if (daysLeft === 7) {
                smsType = 'Upcoming Reminder';
                reminderSentKey = 'day7';
                messageBody = `Hi! Your ${billName} bill of ₹${amount} is due in 7 days (on ${dueDateStr}). Plan ahead!`;
              } else if (daysLeft === 3) {
                smsType = 'Due Soon';
                reminderSentKey = 'day3';
                messageBody = `Reminder: Your ${billName} bill of ₹${amount} is due in 3 days (on ${dueDateStr}).`;
              } else if (daysLeft === 1) {
                smsType = 'Due Tomorrow';
                reminderSentKey = 'day1';
                messageBody = `Heads up! Your ${billName} bill of ₹${amount} is due tomorrow (${dueDateStr}).`;
              } else if (daysLeft === 0) {
                smsType = 'Due Today';
                reminderSentKey = 'day0';
                messageBody = `Your ${billName} bill of ₹${amount} is due TODAY (${dueDateStr}). Please pay now.`;
              } else if (daysLeft < 0) {
                smsType = 'Overdue Alert';
                reminderSentKey = 'overdue';
                messageBody = `OVERDUE: Your ${billName} bill of ₹${amount} was due on ${dueDateStr}. Please pay immediately to avoid penalties.`;
              } else {
                // 8. Skip bills where daysLeft doesn't match any of the 5 trigger points exactly
                continue;
              }

              // 7. Only send SMS if that specific reminder type hasn't already been sent
              const reminderSent = bill.reminderSent || {};
              if (reminderSent[reminderSentKey]) {
                continue; // Already sent this type of reminder
              }

              // 10. Use Twilio client.messages.create() to send SMS to user.phoneNumber from TWILIO_PHONE_NUMBER
              await client.messages.create({
                body: messageBody,
                from: twilioPhoneNumber,
                to: user.phoneNumber
              });

              // Mark this reminder type as sent
              await billDoc.ref.set({
                [`reminderSent.${reminderSentKey}`]: true
              }, { merge: true });

              totalSmsSent++;

            } catch (billError) {
              console.error(`Error processing bill ${billDoc.id} for user ${userDoc.id}:`, billError);
              totalErrors++;
            }
          }
        } catch (userError) {
          console.error(`Error processing user ${userDoc.id}:`, userError);
          totalErrors++;
        }
      }
    } catch (globalError) {
      console.error(`Global error querying users:`, globalError);
      totalErrors++;
    }

    // 12. Log a final summary: total bills checked, total SMS sent, total errors.
    console.log(`Daily Bill Reminders Summary: Total Bills Checked: ${totalBillsChecked}, Total SMS Sent: ${totalSmsSent}, Total Errors: ${totalErrors}`);

    return null;
  });
