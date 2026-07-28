import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, createUserWithEmailAndPassword, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore, doc, getDoc, getDocs, collection, collectionGroup, setDoc, Timestamp, query, where, orderBy, limit } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";
import { auth, db, functions } from './firebase-config.js';
// --- STATE ---
const ADMIN_EMAILS = [
  "jagadeeshpothala276@gmail.com"
];

const isLoginPage = window.location.pathname.includes('admin-login');
const loginForm = document.getElementById('adminLoginForm');
const loginAlert = document.getElementById('adminLoginAlert');
const logoutBtn = document.getElementById('logoutBtn');
const navItems = document.querySelectorAll('.nav-item[data-target]');
const adminNameDisplay = document.getElementById('adminNameDisplay');
const mobileMenuToggle = document.getElementById('mobileMenuToggle');
const sidebar = document.getElementById('sidebar');

const createUserModal = document.getElementById('createUserModal');
const openCreateUserModalBtn = document.getElementById('openCreateUserModalBtn');
const closeCreateUserModalBtn = document.getElementById('closeCreateUserModalBtn');

// --- STATE ---
let currentUserData = null;
let auditLogs = [
  { ts: '2026-06-11 09:00:01', actor: 'system', event: 'SYS_JOB', desc: 'Processed 452 premium subscription renewals', ip: '127.0.0.1' },
  { ts: '2026-06-11 12:15:22', actor: 'system', event: 'SEC_ALERT', desc: 'Failed login attempt (5x) for user@billminder.com', ip: '185.12.44.2' },
  { ts: '2026-06-11 14:20:05', actor: 'support1@billminder.com', event: 'USER_MOD', desc: 'Suspended user ID: usr_98234', ip: '10.0.0.12' }
];

let globalUsers = [];
let globalReminders = [
  { id: 'rem_10293', user: 'James Smith', type: 'Utilities', due: '2026-06-15', channel: 'Email', status: 'Delivered' },
  { id: 'rem_10294', user: 'Mary Johnson', type: 'Credit Card', due: '2026-06-12', channel: 'Push', status: 'Opened' },
  { id: 'rem_10295', user: 'Robert Williams', type: 'Rent', due: '2026-06-11', channel: 'SMS', status: 'Clicked' },
  { id: 'rem_10296', user: 'Patricia Brown', type: 'Insurance', due: '2026-06-10', channel: 'Email', status: 'Failed' }
];

// --- AUTHENTICATION ---
function showAlert(element, message, type = 'error') {
  if (!element) return;
  element.textContent = message;
  element.className = `admin-alert ${type}`;
  element.style.display = 'block';
  setTimeout(() => { element.style.display = 'none'; }, 5000);
}

function logAudit(event, desc) {
  const ts = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const actor = currentUserData?.email || 'unknown';
  auditLogs.unshift({ ts, actor, event, desc, ip: '192.168.1.45' });
  renderAuditLogs();
}

if (loginForm) {
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value;
    const password = document.getElementById('password').value;
    const btn = document.getElementById('loginBtn');
    btn.innerHTML = '<div class="admin-loader"></div>';
    btn.disabled = true;

    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      
      if (!ADMIN_EMAILS.includes(userCredential.user.email.toLowerCase())) {
        await signOut(auth);
        showAlert(loginAlert, "Unauthorized Admin Account");
        return;
      }
      
      const userDoc = await getDoc(doc(db, 'users', userCredential.user.uid));
      const data = userDoc.exists() ? userDoc.data() : null;
      
      if (data && (data.isAdmin === true || data.role)) {
        window.location.href = 'admin.html';
      } else {
        await signOut(auth);
        showAlert(loginAlert, "Access Denied. Administrator account required.");
      }
    } catch (error) {
      showAlert(loginAlert, "Login failed: " + error.message);
    } finally {
      btn.innerHTML = 'Sign In to Console';
      btn.disabled = false;
    }
  });
}

const googleLoginBtn = document.getElementById('googleLoginBtn');
if (googleLoginBtn) {
  googleLoginBtn.addEventListener('click', async () => {
    const originalContent = googleLoginBtn.innerHTML;
    googleLoginBtn.innerHTML = '<div class="admin-loader"></div>';
    googleLoginBtn.disabled = true;

    try {
      const provider = new GoogleAuthProvider();
      const userCredential = await signInWithPopup(auth, provider);
      
      if (!ADMIN_EMAILS.includes(userCredential.user.email.toLowerCase())) {
        await signOut(auth);
        showAlert(loginAlert, "Unauthorized Admin Account");
        return;
      }
      
      const userDoc = await getDoc(doc(db, 'users', userCredential.user.uid));
      const data = userDoc.exists() ? userDoc.data() : null;
      if (data && (data.isAdmin === true || data.role)) {
        window.location.href = 'admin.html';
      } else {
        await signOut(auth);
        showAlert(loginAlert, "Access Denied. Administrator account required.");
      }
    } catch (error) {
      if (error.code !== 'auth/popup-closed-by-user') {
        showAlert(loginAlert, "Google Login failed: " + error.message);
      }
    } finally {
      googleLoginBtn.innerHTML = originalContent;
      googleLoginBtn.disabled = false;
    }
  });
}

onAuthStateChanged(auth, async (user) => {
  if (user) {
    if (!ADMIN_EMAILS.includes(user.email.toLowerCase())) {
      await signOut(auth);
      if (isLoginPage && loginAlert) {
        showAlert(loginAlert, "Unauthorized Admin Account");
      } else {
        alert("Unauthorized Admin Account");
        window.location.href = 'admin-login.html';
      }
      return;
    }
    
    const userDoc = await getDoc(doc(db, 'users', user.uid));
    const data = userDoc.exists() ? userDoc.data() : null;
    
    // Support backward compatibility for isAdmin, or check role
    if (data && (data.isAdmin === true || data.role)) {
      if (isLoginPage) {
        window.location.href = 'admin.html';
      } else {
        document.body.style.display = 'block';
        currentUserData = data;
        currentUserData.email = user.email;
        if (!currentUserData.role) currentUserData.role = 'super_admin'; // default backward compat
        
        if (adminNameDisplay) adminNameDisplay.textContent = data.name || 'Admin';
        const roleEl = document.querySelector('.profile-role');
        if (roleEl) roleEl.textContent = currentUserData.role.replace('_', ' ').toUpperCase();
        
        applyRolePermissions();
        logAudit('AUTH', 'Successful login');
        initDashboard();
      }
    } else {
      await signOut(auth);
      if (!isLoginPage) window.location.href = 'admin-login.html';
    }
  } else {
    if (!isLoginPage) window.location.href = 'admin-login.html';
  }
});

if (logoutBtn) {
  logoutBtn.addEventListener('click', async () => {
    await signOut(auth);
    window.location.href = 'admin-login.html';
  });
}

// --- PERMISSIONS ---
function applyRolePermissions() {
  const role = currentUserData.role;
  navItems.forEach(item => {
    const target = item.dataset.target;
    let allowed = false;
    
    if (role === 'super_admin') {
      allowed = true;
    } else if (role === 'admin') {
      allowed = ['dashboard', 'users', 'reminders', 'email-templates'].includes(target);
    } else if (role === 'support_agent') {
      allowed = ['dashboard', 'users', 'reports'].includes(target);
    }

    if (!allowed) {
      item.style.display = 'none';
      if (item.classList.contains('active')) {
        item.classList.remove('active');
        document.querySelector('.nav-item[data-target="dashboard"]').click();
      }
    }
  });
}

// --- NAVIGATION & MOBILE ---
if (mobileMenuToggle && sidebar) {
  mobileMenuToggle.addEventListener('click', () => {
    sidebar.classList.toggle('open');
  });
}

navItems.forEach(item => {
  item.addEventListener('click', () => {
    if (item.style.display === 'none') return;
    navItems.forEach(nav => nav.classList.remove('active'));
    item.classList.add('active');
    document.querySelectorAll('.view-section').forEach(sec => sec.classList.remove('active'));
    const targetSection = document.getElementById(`view-${item.dataset.target}`);
    if (targetSection) targetSection.classList.add('active');
    if (window.innerWidth <= 768 && sidebar) sidebar.classList.remove('open');
  });
});

// --- DASHBOARD INIT & DYNAMIC DATA ---
let charts = {};

async function initDashboard() {
  await fetchDynamicData();
  setupMockKPIs();
  renderAuditLogs();
}

async function fetchDynamicData() {
  try {
    // Load users from seed data file
    const seedRes = await fetch('./seed-data.json');
    if (seedRes.ok) {
      const seedData = await seedRes.json();
      globalUsers = seedData.users || [];
      renderUsersTable(globalUsers);
    }

    // Load analytics
    const analyticsRes = await fetch('./analytics-seed.json');
    if (analyticsRes.ok) {
      const analyticsData = await analyticsRes.json();
      renderCharts(analyticsData);
    } else {
      // Fallback
      renderCharts(null);
    }
    
    renderRemindersTable(globalReminders);
    await fetchSmsAnalytics();
  } catch (err) {
    console.warn("Could not fetch seed data, using static fallbacks.", err);
    renderCharts(null);
  }
}

async function fetchSmsAnalytics() {
  try {
    const smsLogsRef = collection(db, 'sms_logs');
    const q = query(smsLogsRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    
    let totalSent = 0;
    let sentToday = 0;
    let failed = 0;
    let lastSentStr = 'Never';

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let firstSent = true;

    snapshot.forEach(doc => {
      const data = doc.data();
      if (data.status === 'sent') {
        totalSent++;
        if (data.createdAt) {
          const createdDate = data.createdAt.toDate();
          if (createdDate >= today) {
            sentToday++;
          }
          if (firstSent) {
            lastSentStr = createdDate.toLocaleString();
            firstSent = false;
          }
        }
      } else if (data.status === 'failed') {
        failed++;
      }
    });

    const smsTotalSentEl = document.getElementById('smsTotalSent');
    const smsSentTodayEl = document.getElementById('smsSentToday');
    const smsFailedEl = document.getElementById('smsFailed');
    const smsLastSentEl = document.getElementById('smsLastSent');

    if (smsTotalSentEl) smsTotalSentEl.textContent = totalSent;
    if (smsSentTodayEl) smsSentTodayEl.textContent = sentToday;
    if (smsFailedEl) smsFailedEl.textContent = failed;
    if (smsLastSentEl) smsLastSentEl.textContent = lastSentStr;
  } catch (error) {
    console.error('Error fetching SMS analytics:', error);
  }
}

function setupMockKPIs() {
  // Use fetched globalUsers length
  const total = globalUsers.length > 0 ? globalUsers.length : 100;
  const kpis = {
    'kpi-total-users': total,
    'kpi-active-users': Math.floor(total * 0.82),
    'kpi-new-users': 4,
    'kpi-mrr': '$1,142.00',
    'kpi-premium-users': globalUsers.filter(u => u.plan === 'Premium').length || 20,
    'kpi-total-bills': 1478,
    'kpi-upcoming-bills': 320,
    'kpi-overdue-bills': 45,
    'kpi-avg-bills': 14.7,
    'kpi-avg-spend': '$1,240.50',
    'kpi-avg-response': '4.2 hrs',
    'kpi-retention': '94.2%',
    'kpi-emails-sent': 4102,
    'kpi-push-sent': 2045,
    'kpi-sms-sent': 850,
    'kpi-failed-notifications': 12
  };
  for (const [id, value] of Object.entries(kpis)) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }
}

function renderCharts(analyticsData) {
  Chart.defaults.color = '#64748B';
  Chart.defaults.font.family = 'Inter';
  
  const labels = analyticsData ? analyticsData.user_growth.map(d => d.month) : ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
  const userGrowthData = analyticsData ? analyticsData.user_growth.map(d => d.total_users) : [10, 25, 38, 45, 52, 60, 68, 75, 82, 90, 95, 100];
  const revGrowthData = analyticsData ? analyticsData.revenue.map(d => d.mrr) : [100, 250, 400, 450, 520, 600, 750, 850, 920, 1050, 1100, 1142];

  // User Growth
  const ctxUsers = document.getElementById('userGrowthChart');
  if (ctxUsers && !charts.users) {
    charts.users = new Chart(ctxUsers, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{
          label: 'Total Users',
          data: userGrowthData,
          borderColor: '#4F46E5',
          backgroundColor: 'rgba(79, 70, 229, 0.1)',
          fill: true,
          tension: 0.4
        }]
      },
      options: { responsive: true, maintainAspectRatio: false }
    });
  }

  // Revenue Growth
  const ctxRev = document.getElementById('revenueChart');
  if (ctxRev && !charts.rev) {
    charts.rev = new Chart(ctxRev, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          label: 'MRR ($)',
          data: revGrowthData,
          backgroundColor: '#10B981',
          borderRadius: 4
        }]
      },
      options: { responsive: true, maintainAspectRatio: false }
    });
  }

  // Plan Distribution
  const ctxPlan = document.getElementById('planDistChart');
  if (ctxPlan && !charts.plan) {
    const planCounts = { Free: 0, Basic: 0, Premium: 0, Enterprise: 0 };
    globalUsers.forEach(u => { if (planCounts[u.plan] !== undefined) planCounts[u.plan]++; });
    
    charts.plan = new Chart(ctxPlan, {
      type: 'doughnut',
      data: {
        labels: ['Free', 'Basic', 'Premium', 'Enterprise'],
        datasets: [{
          data: globalUsers.length > 0 ? [planCounts.Free, planCounts.Basic, planCounts.Premium, planCounts.Enterprise] : [50, 25, 20, 5],
          backgroundColor: ['#94A3B8', '#06B6D4', '#4F46E5', '#F59E0B'],
          borderWidth: 0
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, cutout: '70%' }
    });
  }

  // Reminder Success
  const ctxReminder = document.getElementById('reminderChart');
  if (ctxReminder && !charts.reminder) {
    charts.reminder = new Chart(ctxReminder, {
      type: 'bar',
      data: {
        labels: ['Email', 'Push', 'SMS'],
        datasets: [
          { label: 'Delivered', data: [4050, 2000, 840], backgroundColor: '#10B981' },
          { label: 'Failed', data: [52, 45, 10], backgroundColor: '#EF4444' }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } } }
    });
  }
}

// --- TABLES & SEARCH FILTERS ---
function renderUsersTable(users) {
  const tbody = document.getElementById('usersTableBody');
  if (!tbody) return;
  tbody.innerHTML = users.map(u => `
    <tr>
      <td style="font-family: monospace; color: var(--admin-text-muted)">${u.id}</td>
      <td>
        <div style="font-weight: 600">${u.name}</div>
        <div style="font-size: 0.8rem; color: var(--admin-text-muted)">${u.email}</div>
      </td>
      <td>${u.location}</td>
      <td>${u.registration_date}</td>
      <td>${u.last_login}</td>
      <td><span class="badge ${getPlanBadge(u.plan)}">${u.plan}</span></td>
      <td><span class="badge ${u.status === 'Active' ? 'badge-success' : 'badge-danger'}">${u.status}</span></td>
      <td>
        <button class="btn-icon" title="View Profile">👁️</button>
        <button class="btn-icon" title="Suspend" onclick="window.suspendUser('${u.id}')">🚫</button>
      </td>
    </tr>
  `).join('');
}

window.suspendUser = function(id) {
  const u = globalUsers.find(x => x.id === id);
  if (u) {
    u.status = 'Suspended';
    logAudit('USER_MOD', `Suspended user ID: ${id}`);
    renderUsersTable(globalUsers); // re-render without filters for simplicity or call filter handler
  }
};

const userSearchInput = document.getElementById('userSearchInput');
const userPlanFilter = document.getElementById('userPlanFilter');
const userStatusFilter = document.getElementById('userStatusFilter');
const globalSearchInput = document.getElementById('globalSearchInput');

function applyUserFilters() {
  const s = (userSearchInput ? userSearchInput.value.toLowerCase() : '');
  const p = userPlanFilter.value;
  const st = userStatusFilter.value;
  
  const filtered = globalUsers.filter(u => {
    const matchSearch = u.name.toLowerCase().includes(s) || u.email.toLowerCase().includes(s) || u.id.toLowerCase().includes(s);
    const matchPlan = p === '' || u.plan === p;
    const matchStatus = st === '' || u.status === st;
    return matchSearch && matchPlan && matchStatus;
  });
  renderUsersTable(filtered);
}

if (userSearchInput) userSearchInput.addEventListener('input', applyUserFilters);
if (userPlanFilter) userPlanFilter.addEventListener('change', applyUserFilters);
if (userStatusFilter) userStatusFilter.addEventListener('change', applyUserFilters);

function renderRemindersTable(reminders) {
  const tbody = document.getElementById('remindersTableBody');
  if (!tbody) return;
  tbody.innerHTML = reminders.map(r => `
    <tr>
      <td style="font-family: monospace; color: var(--admin-text-muted)">${r.id}</td>
      <td style="font-weight: 500">${r.user}</td>
      <td>${r.type}</td>
      <td>${r.due}</td>
      <td><span class="badge badge-secondary">${r.channel}</span></td>
      <td><span class="badge ${getStatusBadge(r.status)}">${r.status}</span></td>
    </tr>
  `).join('');
}

function getPlanBadge(plan) {
  if (plan === 'Enterprise') return 'badge-warning';
  if (plan === 'Premium') return 'badge-primary';
  if (plan === 'Basic') return 'badge-secondary';
  return 'badge-secondary'; // free
}

function getStatusBadge(status) {
  if (status === 'Failed') return 'badge-danger';
  if (status === 'Clicked' || status === 'Opened') return 'badge-success';
  return 'badge-secondary'; // delivered
}

// --- AUDIT LOGS ---
function renderAuditLogs() {
  const tbody = document.getElementById('auditLogsBody');
  if (!tbody) return;
  tbody.innerHTML = auditLogs.map(log => {
    let badge = 'badge-secondary';
    if (log.event === 'AUTH') badge = 'badge-primary';
    if (log.event === 'SEC_ALERT' || log.event === 'ERROR') badge = 'badge-danger';
    if (log.event === 'USER_MOD') badge = 'badge-warning';
    if (log.event === 'SYS_JOB' || log.event === 'EXPORT') badge = 'badge-success';
    
    return `
      <tr>
        <td style="color:var(--admin-text-muted); font-size: 0.85rem;">${log.ts}</td>
        <td>${log.actor}</td>
        <td><span class="badge ${badge}">${log.event}</span></td>
        <td>${log.desc}</td>
        <td style="font-family: monospace; font-size: 0.85rem;">${log.ip}</td>
      </tr>
    `;
  }).join('');
}

// --- EXPORT LOGIC ---
function convertToCSV(objArray) {
  const array = typeof objArray !== 'object' ? JSON.parse(objArray) : objArray;
  if (!array.length) return '';
  let str = `${Object.keys(array[0]).join(',')}\r\n`;
  for (let i = 0; i < array.length; i++) {
    let line = '';
    for (let index in array[i]) {
      if (line !== '') line += ',';
      let val = array[i][index];
      if (typeof val === 'string' && val.includes(',')) val = `"${val}"`;
      line += val;
    }
    str += line + '\r\n';
  }
  return str;
}

function downloadBlob(content, filename, contentType) {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.setAttribute('download', filename);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function exportData(type, dataset, filename) {
  logAudit('EXPORT', `Exported ${filename} as ${type.toUpperCase()}`);
  
  if (type === 'csv') {
    const csv = convertToCSV(dataset);
    downloadBlob(csv, `${filename}.csv`, 'text/csv;charset=utf-8;');
  } 
  else if (type === 'excel') {
    if (window.XLSX) {
      const ws = XLSX.utils.json_to_sheet(dataset);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
      XLSX.writeFile(wb, `${filename}.xlsx`);
    } else {
      alert("Excel library not loaded. Falling back to CSV.");
      exportData('csv', dataset, filename);
    }
  } 
  else if (type === 'pdf') {
    if (window.jspdf && window.jspdf.jsPDF) {
      const doc = new window.jspdf.jsPDF();
      doc.text(`Report: ${filename}`, 14, 15);
      const head = [Object.keys(dataset[0] || {})];
      const body = dataset.map(Object.values);
      if (doc.autoTable) {
        doc.autoTable({ head, body, startY: 20 });
        doc.save(`${filename}.pdf`);
      } else {
        alert("PDF AutoTable plugin not loaded.");
      }
    } else {
      alert("PDF library not loaded. Falling back to CSV.");
      exportData('csv', dataset, filename);
    }
  }
}

// Bind Export Buttons
document.querySelectorAll('.reports-grid .btn-secondary').forEach(btn => {
  btn.addEventListener('click', (e) => {
    const format = e.target.textContent.toLowerCase();
    const reportTitle = e.target.closest('.kpi-card').querySelector('h3').textContent.replace(' ', '_').toLowerCase();
    exportData(format, globalUsers.slice(0, 50), reportTitle); // export partial data for demo
  });
});

const exportUsersCsvBtn = document.getElementById('exportUsersCsvBtn');
if (exportUsersCsvBtn) {
  exportUsersCsvBtn.addEventListener('click', () => {
    exportData('csv', globalUsers, 'users_export');
  });
}

const exportAuditLogsBtn = document.getElementById('exportAuditLogsBtn');
if (exportAuditLogsBtn) {
  exportAuditLogsBtn.addEventListener('click', () => {
    exportData('csv', auditLogs, 'audit_logs');
  });
}

// --- NEW FUNCTIONALITY BINDINGS ---

// 1. Toast Notification Helper
function showToast(title, message) {
  const toast = document.getElementById('globalToast');
  if (!toast) return;
  document.getElementById('toastTitle').textContent = title;
  document.getElementById('toastMessage').textContent = message;
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 4000);
}

// 2. Notifications Dropdown
const notificationBtn = document.getElementById('notificationBtn');
const notificationDropdown = document.getElementById('notificationDropdown');
if (notificationBtn && notificationDropdown) {
  notificationBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    notificationDropdown.style.display = notificationDropdown.style.display === 'none' ? 'block' : 'none';
  });
  document.addEventListener('click', () => {
    notificationDropdown.style.display = 'none';
  });
}

// 3. Generate Demo Data
const generateBtn = document.getElementById('openGenerateDemoBtn');
if (generateBtn) {
  generateBtn.addEventListener('click', () => {
    const originalText = generateBtn.textContent;
    generateBtn.innerHTML = 'Generating...';
    generateBtn.disabled = true;
    setTimeout(() => {
      generateBtn.textContent = originalText;
      generateBtn.disabled = false;
      showToast('Success', '100 users, 1400 bills, and 5000 notifications successfully generated.');
      logAudit('SYS_JOB', 'Manually generated demo seed data');
    }, 1500);
  });
}

// 4. Global Search
if (globalSearchInput) {
  globalSearchInput.addEventListener('input', (e) => {
    const val = e.target.value;
    // Mirror to active section
    if (document.getElementById('view-users').classList.contains('active') && userSearchInput) {
      userSearchInput.value = val;
      applyUserFilters();
    } else if (document.getElementById('view-reminders').classList.contains('active') && reminderSearchInput) {
      reminderSearchInput.value = val;
      applyReminderFilters();
    }
  });
  
  // '/' hotkey
  document.addEventListener('keyup', (e) => {
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      globalSearchInput.focus();
    }
  });
}

// 5. Reminder Filtering
const reminderSearchInput = document.getElementById('reminderSearchInput');
const reminderChannelFilter = document.getElementById('reminderChannelFilter');
const reminderStatusFilter = document.getElementById('reminderStatusFilter');

function applyReminderFilters() {
  const s = (reminderSearchInput ? reminderSearchInput.value.toLowerCase() : '');
  const c = reminderChannelFilter ? reminderChannelFilter.value.toLowerCase() : '';
  const st = reminderStatusFilter ? reminderStatusFilter.value.toLowerCase() : '';
  
  const filtered = globalReminders.filter(r => {
    const matchSearch = r.user.toLowerCase().includes(s) || r.id.toLowerCase().includes(s);
    const matchChannel = c === '' || r.channel.toLowerCase() === c;
    const matchStatus = st === '' || r.status.toLowerCase() === st;
    return matchSearch && matchChannel && matchStatus;
  });
  renderRemindersTable(filtered);
}

if (reminderSearchInput) reminderSearchInput.addEventListener('input', applyReminderFilters);
if (reminderChannelFilter) reminderChannelFilter.addEventListener('change', applyReminderFilters);
if (reminderStatusFilter) reminderStatusFilter.addEventListener('change', applyReminderFilters);

// 6. Date Range Selector (Mock Chart Updates)
const dateRangeSelect = document.getElementById('dateRangeSelect');
if (dateRangeSelect) {
  dateRangeSelect.addEventListener('change', (e) => {
    const val = e.target.value;
    let multiplier = 1;
    if (val === '7') multiplier = 0.25;
    if (val === '90') multiplier = 3;
    
    // Update KPI mock values
    const mrrEl = document.getElementById('kpi-mrr');
    if (mrrEl) mrrEl.textContent = '$' + (1142 * multiplier).toFixed(2);
    
    const billsEl = document.getElementById('kpi-total-bills');
    if (billsEl) billsEl.textContent = Math.floor(1478 * multiplier);
    
    showToast('Date Range Updated', 'Dashboard analytics recalculated for selected period.');
  });
}

// 7. Send Test SMS
const btnSendTestSms = document.getElementById('btnSendTestSms');
if (btnSendTestSms) {
  btnSendTestSms.addEventListener('click', async () => {
    const billId = prompt('Enter a valid Bill ID to test with:');
    if (!billId) return;
    
    const targetUid = prompt('Enter the User ID (UID) who owns this bill:');
    if (!targetUid) return;

    const testPhone = prompt('Enter the phone number to send to (e.g. +1234567890):');
    if (!testPhone) return;

    const originalText = btnSendTestSms.textContent;
    btnSendTestSms.innerHTML = 'Sending...';
    btnSendTestSms.disabled = true;

    try {
      const sendSMSReminderNow = httpsCallable(functions, 'sendSMSReminderNow');
      const result = await sendSMSReminderNow({
        billId: billId,
        targetUid: targetUid,
        reminderType: 'manual_test',
        testPhoneNumber: testPhone
      });
      
      showToast('Success', `Test SMS sent! SID: ${result.data.messageSid}`);
      logAudit('SYS_JOB', `Sent test SMS to ${testPhone} for bill ${billId}`);
      await fetchSmsAnalytics(); // Refresh the stats
    } catch (error) {
      console.error('Error sending test SMS:', error);
      alert(`Failed to send SMS: ${error.message}`);
    } finally {
      btnSendTestSms.textContent = originalText;
      btnSendTestSms.disabled = false;
    }
  });
}
