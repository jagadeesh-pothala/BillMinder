const fs = require('fs');
const path = require('path');

// --- CONSTANTS & HELPERS ---
const NUM_USERS = 100;
const PLANS = { Free: 50, Basic: 25, Premium: 20, Enterprise: 5 };
const CHANNELS = ['Email', 'Push', 'SMS'];
const REMINDER_STATUSES = ['Delivered', 'Opened', 'Clicked', 'Failed'];

const firstNames = ['James','Mary','Robert','Patricia','John','Jennifer','Michael','Linda','David','Elizabeth','William','Barbara','Richard','Susan','Joseph','Jessica','Thomas','Sarah','Charles','Karen'];
const lastNames = ['Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez','Hernandez','Lopez','Gonzalez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin'];
const cities = ['New York, NY','Los Angeles, CA','Chicago, IL','Houston, TX','Phoenix, AZ','Philadelphia, PA','San Antonio, TX','San Diego, CA','Dallas, TX','San Jose, CA','Austin, TX','Jacksonville, FL','Fort Worth, TX','Columbus, OH','Indianapolis, IN'];

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function randArr(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function randDate(startYear, endYear) {
  const start = new Date(startYear, 0, 1).getTime();
  const end = new Date(endYear, 11, 31).getTime();
  return new Date(start + Math.random() * (end - start)).toISOString().split('T')[0];
}
function randStatus() {
  const roll = Math.random();
  if (roll < 0.8) return 'Delivered';
  if (roll < 0.9) return 'Opened';
  if (roll < 0.98) return 'Clicked';
  return 'Failed';
}

// --- GENERATE USERS ---
let users = [];
let planArray = [];
for (let p in PLANS) { for (let i = 0; i < PLANS[p]; i++) planArray.push(p); }

for (let i = 0; i < NUM_USERS; i++) {
  const fn = randArr(firstNames);
  const ln = randArr(lastNames);
  users.push({
    id: `usr_${10000 + i}`,
    name: `${fn} ${ln}`,
    email: `${fn.toLowerCase()}.${ln.toLowerCase()}${randInt(1,99)}@example.com`,
    phone: `+1${randInt(200,999)}${randInt(200,999)}${randInt(1000,9999)}`,
    location: randArr(cities),
    registration_date: randDate(2024, 2025),
    last_login: randDate(2026, 2026),
    plan: planArray[i],
    status: Math.random() > 0.05 ? 'Active' : 'Suspended'
  });
}

// --- GENERATE BILLS ---
const billCategories = ['Utilities', 'Rent', 'Mortgage', 'Credit Card', 'Insurance', 'Internet', 'Streaming', 'Loan'];
let bills = [];
let totalBills = randInt(1200, 1800);

for (let i = 0; i < totalBills; i++) {
  bills.push({
    id: `bill_${50000 + i}`,
    user_id: randArr(users).id,
    category: randArr(billCategories),
    amount: (Math.random() * 500 + 20).toFixed(2),
    due_date: randDate(2025, 2026),
    status: randArr(['Paid', 'Upcoming', 'Overdue'])
  });
}

// --- GENERATE NOTIFICATIONS (REMINDERS) ---
let notifications = [];
let totalNotifs = randInt(4000, 6000);

for (let i = 0; i < totalNotifs; i++) {
  notifications.push({
    id: `notif_${80000 + i}`,
    user_id: randArr(users).id,
    bill_id: randArr(bills).id,
    channel: randArr(CHANNELS),
    status: randStatus(),
    sent_at: randDate(2025, 2026)
  });
}

// --- GENERATE ANALYTICS ---
const months = ['Jul 2025', 'Aug 2025', 'Sep 2025', 'Oct 2025', 'Nov 2025', 'Dec 2025', 'Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026', 'May 2026', 'Jun 2026'];
let analytics = {
  user_growth: [],
  revenue: []
};

let currentUsers = 10;
let currentRev = 100;
for (let m of months) {
  currentUsers += randInt(5, 12);
  currentRev += randInt(50, 150);
  analytics.user_growth.push({ month: m, total_users: currentUsers });
  analytics.revenue.push({ month: m, mrr: currentRev });
}

// --- EXPORT JSON ---
const seedData = { users, bills, notifications };
fs.writeFileSync(path.join(__dirname, '../seed-data.json'), JSON.stringify(seedData, null, 2));
fs.writeFileSync(path.join(__dirname, '../analytics-seed.json'), JSON.stringify(analytics, null, 2));

// --- EXPORT SQL ---
let sqlStr = `-- Enterprise SaaS Seed Data\n\n`;

// Users Table
sqlStr += `CREATE TABLE IF NOT EXISTS users (id VARCHAR(50), name VARCHAR(100), email VARCHAR(100), phone VARCHAR(20), location VARCHAR(100), registration_date DATE, last_login DATE, plan VARCHAR(20), status VARCHAR(20));\n`;
users.forEach(u => {
  sqlStr += `INSERT INTO users (id, name, email, phone, location, registration_date, last_login, plan, status) VALUES ('${u.id}', '${u.name.replace("'","''")}', '${u.email}', '${u.phone}', '${u.location}', '${u.registration_date}', '${u.last_login}', '${u.plan}', '${u.status}');\n`;
});

// Bills Table
sqlStr += `\nCREATE TABLE IF NOT EXISTS bills (id VARCHAR(50), user_id VARCHAR(50), category VARCHAR(50), amount DECIMAL(10,2), due_date DATE, status VARCHAR(20));\n`;
bills.forEach(b => {
  sqlStr += `INSERT INTO bills (id, user_id, category, amount, due_date, status) VALUES ('${b.id}', '${b.user_id}', '${b.category}', ${b.amount}, '${b.due_date}', '${b.status}');\n`;
});

// Notifications Table
sqlStr += `\nCREATE TABLE IF NOT EXISTS notifications (id VARCHAR(50), user_id VARCHAR(50), bill_id VARCHAR(50), channel VARCHAR(20), status VARCHAR(20), sent_at DATE);\n`;
notifications.forEach(n => {
  sqlStr += `INSERT INTO notifications (id, user_id, bill_id, channel, status, sent_at) VALUES ('${n.id}', '${n.user_id}', '${n.bill_id}', '${n.channel}', '${n.status}', '${n.sent_at}');\n`;
});

fs.writeFileSync(path.join(__dirname, '../seed-data.sql'), sqlStr);

console.log('✅ Demo Data Generation Complete!');
console.log('- seed-data.json (' + users.length + ' users, ' + bills.length + ' bills, ' + notifications.length + ' notifications)');
console.log('- seed-data.sql (Table creations and ' + (users.length + bills.length + notifications.length) + ' inserts)');
console.log('- analytics-seed.json (12 month histories)');
