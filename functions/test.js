const admin = require('firebase-admin');
admin.initializeApp({
  projectId: "billminder-saas"
});
const db = admin.firestore();

async function runReport() {
  try {
    const usersSnap = await db.collection('users').get();
    let totalUsers = 0;
    let planCounts = { trial: 0, starter: 0, professional: 0, business: 0, expired: 0 };
    let totalBills = 0;

    for (const userDoc of usersSnap.docs) {
      totalUsers++;
      const plan = userDoc.data().plan || 'trial';
      if (planCounts[plan] !== undefined) {
        planCounts[plan]++;
      } else if (plan === 'expired') {
        planCounts.expired++;
      }

      const billsSnap = await db.collection(`users/${userDoc.id}/bills`).get();
      totalBills += billsSnap.size;
    }

    console.log("=== FINAL VERIFICATION REPORT ===");
    console.log(`Total Users: ${totalUsers}`);
    console.log(`Total Bills: ${totalBills}`);
    console.log(`Trial Users: ${planCounts.trial}`);
    console.log(`Starter Users: ${planCounts.starter}`);
    console.log(`Professional Users: ${planCounts.professional}`);
    console.log(`Business Users: ${planCounts.business}`);
  } catch (error) {
    console.error("Error running report:", error);
  }
}
runReport();
