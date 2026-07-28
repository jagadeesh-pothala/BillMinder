const functions = require('firebase-functions');
const admin = require('firebase-admin');
const Stripe = require('stripe');
const twilio = require('twilio');
require('dotenv').config({ path: '../.env' }); // Load .env for local testing or when deployed if .env is copied

admin.initializeApp();
const db = admin.firestore();
const stripe = Stripe(functions.config().stripe.secret);

const PRICE_IDS = {
  starter: functions.config().stripe.price_starter,
  professional: functions.config().stripe.price_professional,
  business: functions.config().stripe.price_business
};

const SUCCESS_URL = functions.config().stripe.success_url || 'https://YOUR_DOMAIN/?session_id={CHECKOUT_SESSION_ID}';
const CANCEL_URL = functions.config().stripe.cancel_url || 'https://YOUR_DOMAIN/?canceled=true';

exports.createCheckoutSession = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated to start checkout.');
  }

  const plan = data.plan;
  const priceId = PRICE_IDS[plan];

  if (!priceId) {
    throw new functions.https.HttpsError('invalid-argument', 'Unknown pricing plan requested.');
  }

  const userRef = db.collection('users').doc(context.auth.uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User profile not found.');
  }

  const user = userSnap.data();
  let customerId = user.stripeCustomerId;

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name || 'BillMinder User'
    });
    customerId = customer.id;
    await userRef.update({ stripeCustomerId: customerId });
  }

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: SUCCESS_URL,
    cancel_url: CANCEL_URL,
    metadata: {
      userId: context.auth.uid,
      plan
    }
  });

  return { sessionId: session.id };
});

exports.cancelSubscription = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required to cancel subscription.');
  }

  const userRef = db.collection('users').doc(context.auth.uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User profile not found.');
  }

  const user = userSnap.data();
  if (!user.subscriptionId) {
    throw new functions.https.HttpsError('failed-precondition', 'No active subscription to cancel.');
  }

  await stripe.subscriptions.update(user.subscriptionId, { cancel_at_period_end: true });
  await userRef.update({ subscriptionStatus: 'canceled' });

  return { canceled: true };
});

exports.adminUpdateUser = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }

  const adminUserRef = db.collection('users').doc(context.auth.uid);
  const adminUserSnap = await adminUserRef.get();
  const adminUser = adminUserSnap.data();

  if (!adminUser?.isAdmin) {
    throw new functions.https.HttpsError('permission-denied', 'Only admin users can perform this action.');
  }

  const targetUid = data.userId;
  const updates = data.updates;
  if (!targetUid || !updates) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing user id or update payload.');
  }

  const targetRef = db.collection('users').doc(targetUid);
  await targetRef.update(updates);

  return { success: true };
});

exports.stripeWebhook = functions.https.onRequest(async (req, res) => {
  const signature = req.headers['stripe-signature'];
  const webhookSecret = functions.config().stripe.webhook_secret;

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
  } catch (err) {
    console.error('Stripe webhook verification failed', err.message);
    return res.status(400).send(`Webhook error: ${err.message}`);
  }

  const handleSubscriptionEvent = async (eventData) => {
    const session = eventData;
    const customerId = session.customer;
    const subscriptionId = session.subscription;
    const stripeCustomer = await stripe.customers.retrieve(customerId);
    const userQuery = await db.collection('users').where('stripeCustomerId', '==', customerId).limit(1).get();
    if (userQuery.empty) return;

    const userRef = userQuery.docs[0].ref;
    const userData = userQuery.docs[0].data();

    if (event.type === 'checkout.session.completed') {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      const plan = subscription.items.data[0]?.price?.nickname || 'Starter';
      const usage = plan.toLowerCase().includes('business') ? null : plan.toLowerCase().includes('professional') ? 100 : 50;
      const expiryDate = new Date(subscription.current_period_end * 1000);

      await userRef.update({
        plan: subscription.items.data[0]?.price?.product || 'starter',
        planName: plan,
        subscriptionId: subscription.id,
        subscriptionStatus: subscription.status,
        expiryDate: admin.firestore.Timestamp.fromDate(expiryDate),
        stripeCustomerId: customerId,
        remainingCredits: usage,
        unlimitedScans: plan.toLowerCase().includes('business')
      });

      await db.collection('subscriptions').doc(subscription.id).set({
        userId: userRef.id,
        plan: plan,
        status: subscription.status,
        priceId: subscription.items.data[0]?.price?.id,
        currentPeriodEnd: admin.firestore.Timestamp.fromDate(expiryDate),
        customerId,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return;
    }

    if (event.type === 'invoice.payment_succeeded') {
      const invoice = session;
      const subscription = await stripe.subscriptions.retrieve(invoice.subscription);
      await userRef.update({
        subscriptionStatus: subscription.status,
        expiryDate: admin.firestore.Timestamp.fromDate(new Date(subscription.current_period_end * 1000))
      });
      await db.collection('payments').doc(invoice.id).set({
        userId: userRef.id,
        subscriptionId: subscription.id,
        amount: invoice.amount_paid / 100,
        currency: invoice.currency,
        status: 'succeeded',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return;
    }

    if (event.type === 'customer.subscription.deleted') {
      await userRef.update({ subscriptionStatus: 'canceled' });
      return;
    }
  };

  try {
    await handleSubscriptionEvent(event.data.object);
    res.status(200).send({ received: true });
  } catch (error) {
    console.error('Error processing webhook', error);
    res.status(500).send({ error: error.message });
  }
});

// --- DEMO USER REPAIR & INJECTION WORKFLOW ---
exports.injectDemoUsers = functions.https.onCall(async (data, context) => {
  // Ensure the caller is an admin
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
  }

  const callerDoc = await db.collection('users').doc(context.auth.uid).get();
  if (!callerDoc.exists || callerDoc.data().isAdmin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Only administrators can inject demo users.');
  }

  const usersToCreate = [
    { email: 'user1@gmail.com', plan: 'trial', credits: 20 },
    { email: 'user2@gmail.com', plan: 'starter', credits: 50 },
    { email: 'user3@gmail.com', plan: 'professional', credits: 100 },
    { email: 'user4@gmail.com', plan: 'business', credits: 999999, unlimitedScans: true },
    { email: 'user5@gmail.com', plan: 'trial', credits: 0, subscriptionStatus: 'expired' }
  ];

  const password = 'Test@123';
  const vendors = ['Electricity Bill', 'Water Bill', 'Internet Bill', 'Mobile Bill', 'Credit Card Bill', 'Netflix', 'Amazon Prime', 'Insurance Premium', 'Gas Bill', 'Rent'];
  const realisticAmounts = [499, 899, 1250, 2499, 4500, 8500];
  const categories = ['Utilities', 'Utilities', 'Utilities', 'Utilities', 'Finance', 'Entertainment', 'Entertainment', 'Insurance', 'Utilities', 'Housing'];

  const results = [];

  for (const u of usersToCreate) {
    try {
      let userRecord;
      try {
        // Try to get existing user
        userRecord = await admin.auth().getUserByEmail(u.email);
        // Ensure password is correct
        await admin.auth().updateUser(userRecord.uid, { password: password });
      } catch (e) {
        if (e.code === 'auth/user-not-found') {
          // Create new user if they don't exist
          userRecord = await admin.auth().createUser({
            email: u.email,
            password: password,
          });
        } else {
          throw e;
        }
      }

      const uid = userRecord.uid;

      // Create or Update Firestore Profile
      const userProfile = {
        name: `Demo User (${u.plan})`,
        email: u.email,
        plan: u.plan,
        remainingCredits: u.credits,
        unlimitedScans: u.unlimitedScans || false,
        isAdmin: false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
      
      if (u.subscriptionStatus) {
        userProfile.subscriptionStatus = u.subscriptionStatus;
      }

      // Merge true to repair without destroying potential other fields
      await db.collection('users').doc(uid).set(userProfile, { merge: true });

      // Create 5-10 Realistic Demo Bills
      const numBills = Math.floor(Math.random() * 6) + 5; // 5 to 10
      const billsRef = db.collection(`users/${uid}/bills`);
      
      // Clear existing demo bills to prevent duplicates
      const existingBills = await billsRef.get();
      const batch = db.batch();
      existingBills.forEach(doc => batch.delete(doc.ref));
      await batch.commit();

      for (let i = 0; i < numBills; i++) {
        const vendorIndex = Math.floor(Math.random() * vendors.length);
        const vendor = vendors[vendorIndex];
        const amount = realisticAmounts[Math.floor(Math.random() * realisticAmounts.length)];
        const category = categories[vendorIndex];
        
        const date = new Date();
        date.setDate(date.getDate() + Math.floor(Math.random() * 60) + 1); // 1 to 60 days in future

        await billsRef.add({
          billName: `${vendor} Invoice`,
          vendor: vendor,
          amount: amount,
          dueDate: admin.firestore.Timestamp.fromDate(date),
          category: category,
          status: Math.random() > 0.5 ? 'unpaid' : 'paid',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }

      results.push(`Repaired ${u.email} (UID: ${uid}) - Generated ${numBills} bills`);

    } catch (error) {
      console.error(`Error processing ${u.email}:`, error);
      results.push(`Error processing ${u.email}: ${error.message}`);
    }
  }

  return { success: true, results };
});
// --- SMS REMINDERS ---

function getTwilioClient() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    throw new Error('Twilio credentials missing in environment.');
  }
  return twilio(accountSid, authToken);
}

exports.sendSMSReminderNow = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
  }

  const callerDoc = await db.collection('users').doc(context.auth.uid).get();
  if (!callerDoc.exists || callerDoc.data().isAdmin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Only administrators can send manual SMS.');
  }

  const { billId, targetUid, reminderType, testPhoneNumber } = data;
  if (!billId || !targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'billId and targetUid are required.');
  }

  const userDoc = await db.collection('users').doc(targetUid).get();
  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }
  
  const userData = userDoc.data();
  // Allow overriding phone number for testing purposes if admin provides it
  const phoneNumber = testPhoneNumber || userData.phoneNumber;

  functions.logger.info(`Validating phone number for user ${targetUid}`, { targetUid, billId, phoneNumber, reminderType: reminderType || 'manual' });

  if (userData.smsNotificationsEnabled === false && !testPhoneNumber) {
    return { success: false, message: 'User has disabled SMS notifications.' };
  }

  if (!phoneNumber) {
    throw new functions.https.HttpsError('failed-precondition', 'User does not have a phone number.');
  }

  const billDoc = await db.collection(`users/${targetUid}/bills`).doc(billId).get();
  if (!billDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Bill not found.');
  }

  const billData = billDoc.data();
  const billName = billData.billName;
  const amount = billData.amount;
  const dueDateStr = billData.dueDate ? billData.dueDate.toDate().toLocaleDateString() : 'Unknown';

  let messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due.`;
  if (reminderType === '7_days') {
    messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 7 days on ${dueDateStr}.`;
  } else if (reminderType === '3_days') {
    messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 3 days on ${dueDateStr}.`;
  } else if (reminderType === '1_day') {
    messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due tomorrow.\nAmount: ${amount}`;
  } else if (reminderType === '0_days') {
    messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due today.\nAmount: ${amount}`;
  } else if (reminderType === 'overdue') {
    messageBody = `BillMinder Alert:\nYour bill "${billName}" is overdue.\nPlease make payment immediately.`;
  }

  try {
    functions.logger.info(`Initializing Twilio client for bill ${billId}`, { targetUid, billId, phoneNumber, reminderType: reminderType || 'manual' });
    const client = getTwilioClient();
    
    functions.logger.info(`Sending SMS request to Twilio for ${phoneNumber}`, { targetUid, billId, phoneNumber, reminderType: reminderType || 'manual' });
    const message = await client.messages.create({
      body: messageBody,
      from: process.env.TWILIO_PHONE_NUMBER,
      to: phoneNumber
    });
    functions.logger.info(`Twilio SMS sent successfully. SID: ${message.sid}`, { targetUid, billId, phoneNumber, reminderType: reminderType || 'manual', twilioSid: message.sid, twilioResponse: JSON.stringify(message) });

    const logEntry = {
      uid: targetUid,
      billId: billId,
      billName: billName,
      phoneNumber: phoneNumber,
      reminderType: reminderType || 'manual',
      twilioMessageSid: message.sid,
      status: 'sent',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };

    functions.logger.info(`Writing to Firestore sms_logs for bill ${billId}`, { targetUid, billId, phoneNumber, reminderType: reminderType || 'manual', twilioSid: message.sid });
    await db.collection('sms_logs').add(logEntry);

    return { success: true, messageSid: message.sid };
  } catch (error) {
    functions.logger.error('Error sending SMS:', { error: error.message, targetUid, billId, phoneNumber, reminderType: reminderType || 'manual' });
    
    // Log failure
    await db.collection('sms_logs').add({
      uid: targetUid,
      billId: billId,
      billName: billName,
      phoneNumber: phoneNumber,
      reminderType: reminderType || 'manual',
      twilioMessageSid: null,
      status: 'failed',
      error: error.message,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    throw new functions.https.HttpsError('unknown', `Failed to send SMS: ${error.message}`);
  }
});

// Callable function to process reminders. Can be triggered by Admin or an external cron service (like Google Cloud Scheduler) since Spark plan doesn't support functions.pubsub.schedule.
exports.processSMSReminders = functions.https.onCall(async (data, context) => {
  // Authentication check - only admin or internal service should call this
  if (context.auth) {
    const callerDoc = await db.collection('users').doc(context.auth.uid).get();
    if (!callerDoc.exists || callerDoc.data().isAdmin !== true) {
      throw new functions.https.HttpsError('permission-denied', 'Only administrators can process reminders.');
    }
  }

  const usersSnapshot = await db.collection('users').get();
  const results = { sent: 0, failed: 0, skipped: 0 };
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (const userDoc of usersSnapshot.docs) {
    const userData = userDoc.data();
    const phoneNumber = userData.phoneNumber;
    
    functions.logger.info(`Validating phone number for user ${userDoc.id}`, { targetUid: userDoc.id, phoneNumber });
    if (!phoneNumber) {
      continue;
    }

    if (userData.smsNotificationsEnabled === false) {
      continue;
    }

    const billsSnapshot = await db.collection(`users/${userDoc.id}/bills`).where('status', '==', 'unpaid').get();
    
    for (const billDoc of billsSnapshot.docs) {
      const billData = billDoc.data();
      if (!billData.dueDate) continue;

      const dueDate = billData.dueDate.toDate();
      dueDate.setHours(0, 0, 0, 0);

      const diffTime = dueDate.getTime() - today.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      
      let reminderType = null;
      if (diffDays === 7) reminderType = '7_days';
      else if (diffDays === 3) reminderType = '3_days';
      else if (diffDays === 1) reminderType = '1_day';
      else if (diffDays === 0) reminderType = '0_days';
      else if (diffDays < 0 && diffDays >= -7) reminderType = 'overdue'; // E.g., remind for up to 7 days overdue

      if (!reminderType) continue;

      // Check if already sent
      const logsQuery = await db.collection('sms_logs')
        .where('billId', '==', billDoc.id)
        .where('reminderType', '==', reminderType)
        .where('status', '==', 'sent')
        .limit(1)
        .get();

      if (!logsQuery.empty) {
        results.skipped++;
        continue; // Already sent this reminder type for this bill
      }

      const billName = billData.billName;
      const amount = billData.amount;
      const dueDateStr = dueDate.toLocaleDateString();

      let messageBody = '';
      if (reminderType === '7_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 7 days on ${dueDateStr}.`;
      } else if (reminderType === '3_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 3 days on ${dueDateStr}.`;
      } else if (reminderType === '1_day') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due tomorrow.\nAmount: ${amount}`;
      } else if (reminderType === '0_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due today.\nAmount: ${amount}`;
      } else if (reminderType === 'overdue') {
        messageBody = `BillMinder Alert:\nYour bill "${billName}" is overdue.\nPlease make payment immediately.`;
      }

      try {
        functions.logger.info(`Initializing Twilio client for bill ${billDoc.id}`, { targetUid: userDoc.id, billId: billDoc.id, phoneNumber, reminderType });
        const client = getTwilioClient();
        
        functions.logger.info(`Sending SMS request to Twilio for ${phoneNumber}`, { targetUid: userDoc.id, billId: billDoc.id, phoneNumber, reminderType });
        const message = await client.messages.create({
          body: messageBody,
          from: process.env.TWILIO_PHONE_NUMBER,
          to: phoneNumber
        });
        functions.logger.info(`Twilio SMS sent successfully. SID: ${message.sid}`, { targetUid: userDoc.id, billId: billDoc.id, phoneNumber, reminderType, twilioSid: message.sid, twilioResponse: JSON.stringify(message) });

        functions.logger.info(`Writing to Firestore sms_logs for bill ${billDoc.id}`, { targetUid: userDoc.id, billId: billDoc.id, phoneNumber, reminderType, twilioSid: message.sid });
        await db.collection('sms_logs').add({
          uid: userDoc.id,
          billId: billDoc.id,
          billName: billName,
          phoneNumber: phoneNumber,
          reminderType: reminderType,
          twilioMessageSid: message.sid,
          status: 'sent',
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        results.sent++;
      } catch (error) {
        functions.logger.error(`Error sending SMS to ${phoneNumber} for bill ${billDoc.id}:`, { error: error.message, targetUid: userDoc.id, billId: billDoc.id, phoneNumber, reminderType });
        await db.collection('sms_logs').add({
          uid: userDoc.id,
          billId: billDoc.id,
          billName: billName,
          phoneNumber: phoneNumber,
          reminderType: reminderType,
          twilioMessageSid: null,
          status: 'failed',
          error: error.message,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        results.failed++;
      }
    }
  }

  return { success: true, results };
});

/* 
// To enable automatic scheduling on Blaze plan, uncomment this:
exports.scheduledProcessSMSReminders = functions.pubsub.schedule('every 24 hours').onRun(async (context) => {
  console.log('Running scheduled processSMSReminders...');
  // This calls the logic internally
  // In a real implementation you would extract the logic into a separate function, 
  // but for simplicity, we mock the call here or extract the shared logic.
});
*/

exports.onBillCreated = functions.firestore
  .document('users/{userId}/bills/{billId}')
  .onCreate(async (snap, context) => {
    const DEMO_SMS_MODE = true;

    const billData = snap.data();
    const userId = context.params.userId;
    const billId = context.params.billId;

    functions.logger.info("Bill upload detected", { userId, billId });
    functions.logger.info("Bill Data", billData);

    if (billData.status !== 'unpaid' || !billData.dueDate) {
      functions.logger.info("Bill does not meet criteria for SMS reminder", { status: billData.status, hasDueDate: !!billData.dueDate });
      return null;
    }

    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) return null;

    const userData = userDoc.data();
    functions.logger.info("User Data", { phoneNumber: userData.phoneNumber, smsNotificationsEnabled: userData.smsNotificationsEnabled });
    
    if (!userData.phoneNumber || userData.smsNotificationsEnabled === false) {
      functions.logger.info("User SMS notifications disabled or no phone number");
      return null;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const dueDate = billData.dueDate.toDate();
    dueDate.setHours(0, 0, 0, 0);

    const diffTime = dueDate.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    
    functions.logger.info("Due Date Analysis", { today, dueDate, diffDays });

    let reminderType = null;
    let messageBody = '';
    const billName = billData.billName;
    const amount = billData.amount;
    const dueDateStr = dueDate.toLocaleDateString();

    if (DEMO_SMS_MODE) {
      functions.logger.info("Demo mode active", { billId, userId });
      reminderType = 'demo_immediate';
      messageBody = `BillMinder Demo SMS\n\nBill: ${billName}\nAmount: ₹${amount}\nDue Date: ${dueDateStr}\n\nThis SMS was automatically generated after bill upload for demonstration purposes.`;
    } else {
      if (diffDays === 7) reminderType = '7_days';
      else if (diffDays === 3) reminderType = '3_days';
      else if (diffDays === 1) reminderType = '1_day';
      else if (diffDays === 0) reminderType = '0_days';
      else if (diffDays < 0 && diffDays >= -7) reminderType = 'overdue';

      if (!reminderType) {
        functions.logger.info("No reminder rule matched");
        return null;
      }

      functions.logger.info(`Reminder rule matched: ${reminderType} for bill ${billId}`);

      if (reminderType === '7_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 7 days on ${dueDateStr}.`;
      } else if (reminderType === '3_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" for ${amount} is due in 3 days on ${dueDateStr}.`;
      } else if (reminderType === '1_day') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due tomorrow.\nAmount: ${amount}`;
      } else if (reminderType === '0_days') {
        messageBody = `BillMinder Reminder:\nYour bill "${billName}" is due today.\nAmount: ${amount}`;
      } else if (reminderType === 'overdue') {
        messageBody = `BillMinder Alert:\nYour bill "${billName}" is overdue.\nPlease make payment immediately.`;
      }
    }

    const logsQuery = await db.collection('sms_logs')
      .where('billId', '==', billId)
      .where('reminderType', '==', reminderType)
      .where('status', '==', 'sent')
      .limit(1)
      .get();

    if (!logsQuery.empty) {
      functions.logger.info("Reminder already sent");
      return null;
    }

    functions.logger.info("Twilio Config", {
      sidLoaded: !!process.env.TWILIO_ACCOUNT_SID,
      tokenLoaded: !!process.env.TWILIO_AUTH_TOKEN,
      phoneLoaded: !!process.env.TWILIO_PHONE_NUMBER
    });

    try {
      functions.logger.info("Twilio send started", { phoneNumber: userData.phoneNumber, reminderType, billId });
      const client = getTwilioClient();
      
      const message = await client.messages.create({
        body: messageBody,
        from: process.env.TWILIO_PHONE_NUMBER,
        to: userData.phoneNumber
      });
      
      functions.logger.info("Twilio SID returned", { sid: message.sid });

      await db.collection('sms_logs').add({
        uid: userId,
        billId: billId,
        billName: billName,
        phoneNumber: userData.phoneNumber,
        reminderType: reminderType,
        twilioMessageSid: message.sid,
        status: 'sent',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      functions.logger.info("sms_logs record created");

    } catch (error) {
      functions.logger.error(`Error sending SMS`, { error: error.message, billId });
      await db.collection('sms_logs').add({
        uid: userId,
        billId: billId,
        billName: billName,
        phoneNumber: userData.phoneNumber,
        reminderType: reminderType,
        twilioMessageSid: null,
        status: 'failed',
        error: error.message,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      functions.logger.info("sms_logs record created for failed SMS");
    }

    return null;
  });

exports.dailyBillReminders = require('./reminderScheduler').dailyBillReminders;
exports.extractBillFromImage = require('./billOcrExtractor').extractBillFromImage;
