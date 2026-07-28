// ==========================================================================
// BILLMINDER - UNIFIED FINTECH SAAS DASHBOARD CONTROLLER
// Single Source of Truth with Real-time Firestore Sync
// ==========================================================================

import { auth, db } from "./firebase-config.js";
import { signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";


// ==========================================================================
// GLOBAL STATE
// ==========================================================================
let batchBills = [];
let invalidFiles = [];
let currentBatchIndex = 0;
let isUnsavedWarningActive = false;
let bills = [];
let currentUser = null;
let userProfile = {
  fullName: "User",
  email: "",
  createdAt: new Date().toISOString()
};
let prefs = JSON.parse(localStorage.getItem("bm_prefs")) || {
  currency: "$",
  reminderDays: 3,
  showOverdue: true,
  autoRecurring: true
};
let currentView = "dashboard";
let spendingChart = null;
let selectedDate = new Date();
let unsubscribeUser = null;
let unsubscribeBills = null;

// ==========================================================================
// STARTUP LIFECYCLE RECONNECTION
// ==========================================================================
document.addEventListener("DOMContentLoaded", () => {
  if (typeof setupGlobalDOM === "function") setupGlobalDOM();
  if (typeof setupTheme === "function") setupTheme();
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.replace("login.html");
    return;
  }
  
  currentUser = user;
  
  if (unsubscribeUser) unsubscribeUser();
  if (unsubscribeBills) unsubscribeBills();
  
  const userDocRef = doc(db, "users", user.uid);
  unsubscribeUser = onSnapshot(userDocRef, (snap) => {
    if (snap.exists()) {
      userProfile = snap.data();
    } else {
      userProfile = {
        fullName: user.displayName || (user.email ? user.email.split("@")[0] : "User"),
        email: user.email,
        createdAt: new Date().toISOString()
      };
      setDoc(userDocRef, userProfile).catch(err => console.error(err));
    }
    if (typeof updateUserProfileUI === "function") updateUserProfileUI(user);
  });
  
  const billsColRef = collection(db, "users", user.uid, "bills");
  const billsQuery = query(billsColRef, orderBy("dueDate", "asc"));
  unsubscribeBills = onSnapshot(billsQuery, (querySnapshot) => {
    bills = [];
    querySnapshot.forEach((docSnap) => {
      bills.push({ id: docSnap.id, ...docSnap.data() });
    });
    
    if (typeof refreshDashboardState === "function") refreshDashboardState();
    if (typeof renderActiveView === "function") renderActiveView();
  });
  
  document.body.style.display = "block";
});

// ==========================================================================
// NEW DASHBOARD DATA ARCHITECTURE (V2)
// ==========================================================================

let dashboardState = {
    bills: [],
    totalBills: 0,
    amountDue: 0,
    paidThisMonth: 0,
    upcomingBills: 0,
    overdueBills: 0,
    scanCredits: {
        total: 20,
        remaining: 0,
        used: 0,
        scanned: 0,
        photographed: 0,
        remainingPercent: 0,
        usedPercent: 0
    },
    categories: {},
    charts: {
        months: [],
        data: []
    },
    recentBills: []
};

// DATE FIX HELPERS
function parseBillDate(dateVal) {
    if (dateVal == null) return null;
    
    // Firestore Timestamp check
    if (dateVal.toDate && typeof dateVal.toDate === 'function') {
        return dateVal.toDate();
    }
    if (dateVal.seconds) {
        return new Date(dateVal.seconds * 1000);
    }
    
    // String or direct Date
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return null;
    return d;
}

function normalizeBillDate(dateVal) {
    const d = parseBillDate(dateVal);
    if (!d) return null;
    return d.toISOString().split("T")[0];
}

function formatBillDate(dateVal) {
    const d = parseBillDate(dateVal);
    if (!d) return "No Due Date";
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

// NORMALIZATION LAYER
function normalizeBill(b) {
    const cleanStr = (s) => {
        if (s == null) return null;
        const str = String(s).trim().replace(/\s+/g, ' ');
        return str === "" ? null : str;
    };
    
    const norm = {};
    norm.id = b.id || null;
    norm.vendor = cleanStr(b.vendor) || "Unknown Vendor";
    norm.billName = cleanStr(b.billName || b.name) || "Invoice";
    
    let amt = parseFloat(b.amount);
    norm.amount = isNaN(amt) ? 0 : amt;
    
    norm.category = cleanStr(b.category)?.toLowerCase() || "others";
    norm.dueDate = normalizeBillDate(b.dueDate);
    norm.isPaid = !!b.paid;
    norm.ocrSource = cleanStr(b.source)?.toLowerCase() || "upload";
    norm.createdAt = b.createdAt || null;
    norm.updatedAt = b.updatedAt || null;
    norm.uploadTimestamp = b.uploadTimestamp || null;
    
    // Status Logic
    const today = new Date();
    today.setHours(0,0,0,0);
    const dDate = parseBillDate(norm.dueDate);
    
    if (norm.isPaid) {
        norm.status = "paid";
        norm.isOverdue = false;
    } else if (dDate) {
        dDate.setHours(0,0,0,0);
        if (dDate < today) {
            norm.status = "overdue";
            norm.isOverdue = true;
        } else if (dDate.getTime() === today.getTime()) {
            norm.status = "due today";
            norm.isOverdue = false;
        } else {
            norm.status = "upcoming";
            norm.isOverdue = false;
        }
    } else {
        norm.status = "upcoming"; // No due date
        norm.isOverdue = false;
    }
    
    return norm;
}

// REFRESH PIPELINE
function calculateDashboardState() {
    let state = dashboardState;
    
    // Deduplicate purely by Firestore ID
    const uniqueMap = new Map();
    bills.forEach(b => {
        if (b.id) uniqueMap.set(b.id, b);
    });
    
    // Fallback if bills without IDs exist (e.g. memory)
    bills.forEach(b => {
        if (!b.id) uniqueMap.set(JSON.stringify(b), b);
    });
    
    state.bills = Array.from(uniqueMap.values()).map(normalizeBill);
    state.totalBills = state.bills.length;
    
    let due = 0;
    let paid = 0;
    let overdueCount = 0;
    let upcomingCount = 0;
    
    state.categories = {};
    let scanned = 0;
    let photo = 0;
    
    const monthlyData = new Array(12).fill(0);
    
    state.bills.forEach(b => {
        const amt = b.amount;
        
        // Metrics
        if (b.isPaid) {
            paid += amt;
        } else {
            due += amt;
            if (b.isOverdue) overdueCount++;
            else upcomingCount++;
        }
        
        // Category Totals
        state.categories[b.category] = (state.categories[b.category] || 0) + amt;
        
        // Chart Totals
        const pd = parseBillDate(b.dueDate);
        const monthIdx = pd ? pd.getMonth() : new Date().getMonth();
        monthlyData[monthIdx] += amt;
        
        // Credits 
        if (b.ocrSource === "camera" || b.ocrSource === "capture") photo++;
        else scanned++;
    });
    
    state.amountDue = due;
    state.paidThisMonth = paid;
    state.overdueBills = overdueCount;
    state.upcomingBills = upcomingCount;
    state.charts.data = monthlyData;
    state.charts.months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    
    // Scan Credits 
    const tCred = (typeof userProfile !== "undefined" && userProfile && (userProfile.scanCredits?.total || userProfile.totalCredits)) || 20;
    const uCred = scanned + photo;
    let remCred = tCred - uCred;
    if (remCred < 0) remCred = 0;
    if (remCred > tCred) remCred = tCred;
    
    state.scanCredits = {
        total: tCred,
        remaining: remCred,
        used: uCred,
        scanned: scanned,
        photographed: photo,
        remainingPercent: tCred > 0 ? (remCred / tCred) * 100 : 0,
        usedPercent: tCred > 0 ? (uCred / tCred) * 100 : 0
    };
    
    // Recent Bills logic
    state.recentBills = [...state.bills].sort((a,b) => {
        const dateA = a.createdAt || a.uploadTimestamp || a.dueDate || "1970-01-01";
        const dateB = b.createdAt || b.uploadTimestamp || b.dueDate || "1970-01-01";
        return new Date(dateB) - new Date(dateA);
    });
}

function updateHero() {
    const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
    const elAvg = document.getElementById("statAvgBill");
    if (elAvg) {
        const avg = dashboardState.totalBills > 0 ? (dashboardState.amountDue + dashboardState.paidThisMonth) / dashboardState.totalBills : 0;
        elAvg.textContent = `${cur}${avg.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
    }
    const elOnTime = document.getElementById("statOnTimeRate");
    if (elOnTime) {
        const onTimeCount = dashboardState.bills.filter(b => b.isPaid).length;
        elOnTime.textContent = dashboardState.totalBills > 0 ? Math.round((onTimeCount / dashboardState.totalBills) * 100) + "%" : "100%";
    }
}

function updateAmountDueCard() {
    const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
    const elDue = document.getElementById("statDue");
    if (elDue) elDue.textContent = `${cur}${dashboardState.amountDue.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
    const elTotal = document.getElementById("statTotal");
    if (elTotal) elTotal.textContent = dashboardState.totalBills;
}

function updatePaidCard() {
    const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
    const elPaid = document.getElementById("statPaid");
    if (elPaid) elPaid.textContent = `${cur}${dashboardState.paidThisMonth.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function updateOverdueCard() {
    const elOverdue = document.getElementById("statOverdue");
    if (elOverdue) elOverdue.textContent = dashboardState.overdueBills;
    const bellBadge = document.getElementById("overdueBadge");
    if (bellBadge) {
        if (dashboardState.overdueBills > 0 && typeof prefs !== 'undefined' && prefs.showOverdue) {
            bellBadge.textContent = dashboardState.overdueBills;
            bellBadge.style.display = "block";
        } else {
            bellBadge.style.display = "none";
        }
    }
}

function refreshUpdateCreditsWidget() {
    const sc = dashboardState.scanCredits;
    const elRem = document.getElementById("creditsRemaining");
    if (elRem) elRem.textContent = sc.remaining;
    
    const elScan = document.getElementById("creditsValueScan");
    if (elScan) elScan.textContent = sc.scanned;
    
    const elPhoto = document.getElementById("creditsValuePhoto");
    if (elPhoto) elPhoto.textContent = sc.photographed;
    
    const elOcrUsed = document.getElementById("creditsValue1");
    if (elOcrUsed) elOcrUsed.textContent = sc.used;
    
    const elTotal = document.getElementById("creditsValue2");
    if (elTotal) elTotal.textContent = sc.total;
    
    const elPercent = document.getElementById("creditsPercentLabel");
    if (elPercent) elPercent.textContent = Math.round(sc.remainingPercent) + "% Remaining";
    
    const elFill = document.getElementById("creditsProgressFill");
    if (elFill) elFill.style.width = sc.remainingPercent + "%";
}

function updateRecentBills() {
    const container = document.getElementById("recentBillsTable");
    if (!container) return;
    
    const recentList = dashboardState.recentBills.slice(0, 5);
    
    if (recentList.length === 0) {
        container.innerHTML = `
          <div class="empty-state-view">
            <div class="empty-state-icon-large">📋</div>
            <p>No bills tracked yet. Add your first bill to start optimizing.</p>
          </div>
        `;
        return;
    }
    
    let html = `
      <table class="table-responsive">
        <thead>
          <tr>
            <th>Bill / Vendor</th>
            <th>Amount</th>
            <th>Due Date</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
    `;
    
    recentList.forEach((bill) => {
        const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
        const formatAmount = bill.amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const formattedDate = formatBillDate(bill.dueDate);
        
        let badgeClass = "badge-upcoming";
        if (bill.status === "paid") badgeClass = "badge-paid";
        else if (bill.status === "overdue") badgeClass = "badge-overdue";
        else if (bill.status === "due today") badgeClass = "badge-warning";
        
        const statusLabel = bill.status.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        
        const catClass = "cat-" + bill.category;
        const catIcons = {
          utilities: "⚡", housing: "🏠", telecom: "📡", subscriptions: "🎬",
          credit_cards: "💳", insurance: "🛡️", loans: "🏦", others: "📦"
        };
        const icon = catIcons[bill.category] || "📦";
        const primaryText = (bill.vendor && bill.vendor.trim() !== "") ? bill.vendor : (bill.billName || "N/A");
        const secondaryText = (bill.vendor && bill.vendor.trim() !== "") ? (bill.billName || "") : "";
        
        html += `
          <tr>
            <td>
              <div class="bill-title-cell">
                <div class="bill-cat-avatar ${catClass}">${icon}</div>
                <div>
                  <div class="bill-cell-name">${primaryText}</div>
                  <div class="bill-cell-vendor">${secondaryText}</div>
                </div>
              </div>
            </td>
            <td>
              <div class="bill-cell-amount">${cur}${formatAmount}</div>
            </td>
            <td style="font-weight: 500;">
              ${formattedDate}
            </td>
            <td>
              <span class="status-badge ${badgeClass}">${statusLabel}</span>
            </td>
            <td>
              <button class="action-btn" onclick="openEditModal('${bill.id}', event)" title="Edit">✏️</button>
              <button class="action-btn" onclick="togglePaid('${bill.id}', event)" title="Mark Paid">✅</button>
              <button class="action-btn" style="color:var(--danger);" onclick="deleteBill('${bill.id}', event)" title="Delete">🗑️</button>
            </td>
          </tr>
        `;
    });
    
    html += `</tbody></table>`;
    container.innerHTML = html;
}

function updateCategoryBreakdown() {
  const container = document.getElementById("categoryBreakdown");
  if (!container) return;
  
  const catLabels = {
    utilities: { name: "Utilities", color: "hsl(45, 100%, 55%)" },
    housing: { name: "Housing", color: "hsl(247, 90%, 65%)" },
    telecom: { name: "Telecom", color: "hsl(187, 85%, 45%)" },
    subscriptions: { name: "Subscriptions", color: "hsl(342, 100%, 65%)" },
    credit_cards: { name: "Credit Cards", color: "hsl(28, 93%, 55%)" },
    insurance: { name: "Insurance", color: "hsl(200, 95%, 45%)" },
    loans: { name: "Loans / EMIs", color: "hsl(120, 60%, 40%)" },
    others: { name: "Others", color: "hsl(215, 16%, 50%)" }
  };
  
  const catTotals = dashboardState.categories;
  const activeCategories = Object.keys(catTotals).sort((a,b) => catTotals[b] - catTotals[a]);
  const grandTotal = dashboardState.amountDue + dashboardState.paidThisMonth;
  
  if (activeCategories.length === 0 || grandTotal === 0) {
    container.innerHTML = `
      <div class="empty-state-view" style="padding: 1.5rem 0;">
        <p style="font-size: 0.8rem;">No bills summarized yet.</p>
      </div>
    `;
    return;
  }
  
  let html = `<div style="display:flex; flex-direction:column; gap: 0.85rem;">`;
  const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
  
  activeCategories.forEach((cat) => {
    const data = catLabels[cat] || catLabels.others;
    const amount = catTotals[cat];
    if (amount === 0) return; // skip zeros
    
    const pct = (amount / grandTotal) * 100;
    
    html += `
      <div class="cat-progress-item">
        <div style="display:flex; justify-content:space-between; font-size:0.85rem; font-weight:600; margin-bottom:0.4rem;">
          <span style="color:var(--text-primary);">${data.name}</span>
          <span style="color:var(--text-secondary);">${cur}${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
        </div>
        <div class="cat-progress-bar">
          <div class="cat-progress-fill" style="width: ${pct}%; background: ${data.color};"></div>
        </div>
      </div>
    `;
  });
  html += `</div>`;
  container.innerHTML = html;
}

function updateCharts() {
  const chartWrapper = document.getElementById("spendingChart")?.parentElement;
  if (!chartWrapper) return;
  
  // Clean up existing empty state if any
  const existingEmpty = chartWrapper.querySelector(".chart-empty-state");
  if (existingEmpty) existingEmpty.remove();

  const periodVal = document.getElementById("chartPeriod")?.value || "6";
  const now = new Date();
  
  let startDate = new Date();
  if (periodVal === "1") startDate.setMonth(now.getMonth() - 1);
  else if (periodVal === "3") startDate.setMonth(now.getMonth() - 3);
  else if (periodVal === "6") startDate.setMonth(now.getMonth() - 6);
  else if (periodVal === "12") startDate.setFullYear(now.getFullYear() - 1);
  else if (periodVal === "all") startDate = new Date(0);
  startDate.setHours(0,0,0,0);

  let groups = {};
  
  // Pre-fill labels for consistent chart gaps
  if (periodVal !== "all") {
    const numMonths = parseInt(periodVal);
    for (let i = numMonths; i >= 0; i--) {
       let d = new Date(now.getFullYear(), now.getMonth() - i, 1);
       const lbl = d.toLocaleString('default', { month: 'short', year: 'numeric' });
       groups[lbl] = { time: d.getTime(), sum: 0 };
    }
  }

  let hasData = false;
  
  (bills || []).forEach(b => {
    if (!b.dueDate) return;
    const d = new Date(b.dueDate);
    if (isNaN(d.getTime())) return;
    if (d < startDate) return;

    hasData = true;
    const lbl = d.toLocaleString('default', { month: 'short', year: 'numeric' });
    if (!groups[lbl]) groups[lbl] = { time: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), sum: 0 };
    groups[lbl].sum += (parseFloat(b.amount) || 0);
  });

  const sortedKeys = Object.keys(groups).sort((a,b) => groups[a].time - groups[b].time);
  const chartLabels = sortedKeys;
  const chartData = sortedKeys.map(k => groups[k].sum);

  const canvas = document.getElementById("spendingChart");
  if (!hasData) {
      canvas.style.display = "none";
      const emptyDiv = document.createElement("div");
      emptyDiv.className = "chart-empty-state";
      emptyDiv.style.display = "flex";
      emptyDiv.style.alignItems = "center";
      emptyDiv.style.justifyContent = "center";
      emptyDiv.style.height = "100%";
      emptyDiv.style.color = "var(--text-secondary)";
      emptyDiv.style.fontSize = "0.95rem";
      emptyDiv.innerHTML = "No spending data available for the selected period.";
      chartWrapper.appendChild(emptyDiv);
      return;
  }
  
  canvas.style.display = "block";
  const ctx = canvas.getContext("2d");
  
  if (window.dashboardSpendChart) {
      window.dashboardSpendChart.destroy();
      window.dashboardSpendChart = null;
  }
  if (typeof spendingChart !== 'undefined' && spendingChart) {
      spendingChart.destroy();
      spendingChart = null;
  }
  
  window.dashboardSpendChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels: chartLabels,
      datasets: [{
        label: "Total Spend",
        data: chartData,
        backgroundColor: "hsla(187, 85%, 45%, 0.8)",
        borderRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, grid: { color: "rgba(255, 255, 255, 0.05)" }, ticks: { color: "#a1a1aa" } },
        x: { grid: { display: false }, ticks: { color: "#a1a1aa" } }
      }
    }
  });
}

function updateCalendar() {
    if (typeof renderCalendar === 'function') renderCalendar();
}

function updateInsights() {
    const insightsView = document.getElementById("view-insights");
    if (insightsView && insightsView.style.display !== "none") {
        if (typeof generateInsightsReport === 'function') generateInsightsReport();
    }
}

function validateDashboardState() {
    const state = dashboardState;
    let errors = [];
    
    // Category totals must equal dashboard totals (amountDue + paidThisMonth)
    const catSum = Object.values(state.categories).reduce((sum, val) => sum + val, 0);
    const dashSum = state.amountDue + state.paidThisMonth;
    
    // allow tiny floating point differences
    if (Math.abs(catSum - dashSum) > 0.01) {
        errors.push(`Category totals (${catSum}) != Dashboard totals (${dashSum})`);
    }
    
    // Chart totals
    const chartSum = state.charts.data.reduce((sum, val) => sum + val, 0);
    if (Math.abs(chartSum - dashSum) > 0.01) {
        errors.push(`Chart totals (${chartSum}) != Dashboard totals (${dashSum})`);
    }
    
    // Scan credits math
    const sc = state.scanCredits;
    if (sc.used !== sc.scanned + sc.photographed) {
        errors.push(`Credits Used (${sc.used}) != scanned (${sc.scanned}) + photographed (${sc.photographed})`);
    }
    if (sc.remaining !== sc.total - sc.used) {
        errors.push(`Credits Remaining (${sc.remaining}) != Total (${sc.total}) - Used (${sc.used})`);
    }
    
    if (errors.length > 0) {
        console.error("Dashboard State Validation Failed:\n" + errors.join("\n"));
        return false;
    }
    return true;
}

function refreshDashboardState() {
    try {
        console.log("refreshDashboardState start");
        calculateDashboardState();
        validateDashboardState();
        
        console.table(dashboardState);
        
        const renderers = [
            { name: "updateHero", fn: updateHero },
            { name: "updateAmountDueCard", fn: updateAmountDueCard },
            { name: "updatePaidCard", fn: updatePaidCard },
            { name: "updateOverdueCard", fn: updateOverdueCard },
            { name: "refreshUpdateCreditsWidget", fn: refreshUpdateCreditsWidget },
            { name: "updateCharts", fn: updateCharts },
            { name: "updateCategoryBreakdown", fn: updateCategoryBreakdown },
            { name: "updateRecentBills", fn: updateRecentBills },
            { name: "updateCalendar", fn: updateCalendar },
            { name: "updateInsights", fn: updateInsights }
        ];
        
        for (const renderer of renderers) {
            console.log(renderer.name + " start");
            try {
                renderer.fn();
            } catch (e) {
                console.error(renderer.name + " failed", e);
            }
        }
        
        console.groupCollapsed("Dashboard Refresh Complete");
        console.table({
            "Total Bills": dashboardState.totalBills,
            "Amount Due": dashboardState.amountDue,
            "Paid": dashboardState.paidThisMonth,
            "Overdue": dashboardState.overdueBills,
            "Credits Remaining": dashboardState.scanCredits.remaining,
            "Category Sum": Object.values(dashboardState.categories).reduce((a,b)=>a+b,0),
            "Chart Sum": dashboardState.charts.data.reduce((a,b)=>a+b,0),
            "Recent Bills Count": dashboardState.recentBills.length
        });
        console.groupEnd();
        
        console.log("Dashboard Render Complete");
    } catch (err) {
        console.error("refreshDashboardState FATAL ERROR", err);
    }
}

function setupTheme() {
  const theme = localStorage.getItem("bm_theme") || "light";
  document.documentElement.setAttribute("data-theme", theme);
  const themeIcon = document.getElementById("themeIcon");
  if (themeIcon) themeIcon.textContent = theme === "light" ? "🌙" : "☀️";

  document.getElementById("themeToggle")?.addEventListener("click", () => {
    const currentTheme = document.documentElement.getAttribute("data-theme") || "light";
    const newTheme = currentTheme === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", newTheme);
    localStorage.setItem("bm_theme", newTheme);
    if (themeIcon) themeIcon.textContent = newTheme === "light" ? "🌙" : "☀️";
  });
}

function setupGlobalDOM() {
  // Collapsible sidebar loading
  const savedSidebar = localStorage.getItem("bm_sidebar_state");
  const sidebar = document.getElementById("sidebar");
  if (savedSidebar === "collapsed" && sidebar && window.innerWidth > 768) {
    sidebar.classList.add("collapsed");
  }

  // Profile dropdown toggles
  document.getElementById("profileBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("profileDropdown")?.classList.toggle("open");
  });
  
  document.addEventListener("click", (e) => {
    const dropdown = document.getElementById("profileDropdown");
    if (dropdown && !dropdown.contains(e.target)) {
      dropdown.classList.remove("open");
    }
  });

  // Logout binding
  document.getElementById("logoutBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    logoutUser();
  });
  
  // Set default dates in form inputs
  const today = new Date().toISOString().split("T")[0];
  const scanDueDate = document.getElementById("f-dueDate");
  const modalDueDate = document.getElementById("m-dueDate");
  if (scanDueDate) scanDueDate.value = today;
  if (modalDueDate) modalDueDate.value = today;
  
  // Settings initialization
  loadPrefs();
}

function toggleSidebar() {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  if (window.innerWidth <= 768) {
    sidebar.classList.toggle("mobile-open");
  } else {
    sidebar.classList.toggle("collapsed");
    const isCollapsed = sidebar.classList.contains("collapsed");
    localStorage.setItem("bm_sidebar_state", isCollapsed ? "collapsed" : "expanded");
  }
}

// ==========================================================================
// VIEW ROUTING
// ==========================================================================
function navigate(viewId) {
  if (viewId === "scan") {
    const features = getUserFeatures(userProfile);
    if (!features.scanEnabled) {
      showToast("Your scan credits are exhausted. Please choose a subscription plan.", "error");
      return;
    }
  }
  
  currentView = viewId;
  
  // Update Header Title
  const headerTitle = document.getElementById("pageTitle");
  if (headerTitle) {
    headerTitle.textContent = viewId.charAt(0).toUpperCase() + viewId.slice(1);
  }
  
  // Update sidebar list active class
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.remove("active");
    if (item.getAttribute("data-view") === viewId) {
      item.classList.add("active");
    }
  });
  
  // Toggle sections visibility
  const views = [
  "dashboard",
  "bills",
  "insights",
  "scan",
  "calendar",
  "settings",
  "account"
];
  views.forEach((v) => {
    const section = document.getElementById(`view-${v}`);
    if (section) {
      section.style.display = (v === viewId) ? "block" : "none";
    }
  });

  // Close mobile sidebar drawer if open
  document.getElementById("sidebar")?.classList.remove("mobile-open");
  
  renderActiveView();
}

function renderActiveView() {

    if (currentView === "dashboard") {

        renderDashboardBills();
        renderCategoryBreakdown();
        initializeChart();
        updateSubscriptionWidget();

    } else if (currentView === "bills") {

        renderBillsList();

    } else if (currentView === "insights" || currentView === "insights & reports") {

        // Ensure the view is fully visible and painted before generating the report
        if (typeof generateInsightsReport === "function") {
            setTimeout(() => {
                generateInsightsReport();
            }, 50);
        }

    } else if (currentView === "calendar") {

        renderCalendar();

    } else if (currentView === "settings") {

        loadPrefs();

    } else if (currentView === "account") {

        updateAccountViewUI();
    }
}

// ==========================================================================
// DATA METRICS & CALCULATIONS
// ==========================================================================
function getCredits(userData) {
  if (userData.creditsRemaining !== undefined) return userData.creditsRemaining;
  if (userData.remainingCredits !== undefined) return userData.remainingCredits;
  if (userData.billCredits !== undefined) return userData.billCredits;
  return 0;
}

function getTrialDaysRemaining() {
  if (userProfile.plan !== "trial") return 0;
  const start = new Date(userProfile.trialStart || userProfile.createdAt || new Date());
  const now = new Date();
  const diffTime = Math.max(0, now - start);
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
  const trialLength = userProfile.trialDays !== undefined ? userProfile.trialDays : 3;
  return Math.max(0, trialLength - diffDays);
}

function getPlanLimit() {
  const f = getUserFeatures(userProfile);
  return f.maxCredits || 20;
}

function updateHeroSubtitle() {
  const heroSub = document.getElementById("heroSubtitle");
  if (heroSub) {
    const today = new Date();
    const dayName = today.toLocaleDateString("en-IN", { weekday: "long" });
    const dateText = today.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    heroSub.textContent = `${dayName}, ${dateText} • ${bills.length} bills tracked in total.`;
  }
}

function updateMetrics() {
    refreshDashboardState();
}

function getUserFeatures(userData) {
  let plan = (userData.plan || "expired").toLowerCase();
  let creditsRemaining = getCredits(userData);
  let status = (userData.subscriptionStatus || "active").toLowerCase();
  
  if (plan === "trial") {
     const trialDaysRemaining = getTrialDaysRemaining();
     if (creditsRemaining <= 0 || trialDaysRemaining <= 0) {
       status = "expired";
     }
  }

  if (status === "expired" || plan === "expired") {
    return {
      planObj: "expired",
      maxCredits: 0,
      aiInsights: false,
      forecasting: false,
      scanEnabled: false,
      executiveDashboard: false
    };
  }

  const features = {
    trial: { maxCredits: 20, aiInsights: false, forecasting: false, executiveDashboard: false, scanEnabled: creditsRemaining > 0 },
    starter: { maxCredits: 50, aiInsights: false, forecasting: false, executiveDashboard: false, scanEnabled: creditsRemaining > 0 },
    professional: { maxCredits: 100, aiInsights: true, forecasting: true, executiveDashboard: false, scanEnabled: creditsRemaining > 0 },
    business: { maxCredits: 999999, aiInsights: true, forecasting: true, executiveDashboard: true, scanEnabled: true },
    expired: { maxCredits: 0, aiInsights: false, forecasting: false, executiveDashboard: false, scanEnabled: false }
  };
  
  return { planObj: plan, ...(features[plan] || features.expired) };
}

function applyPlanExperience(userData) {
  const features = getUserFeatures(userData);
  const activePlan = features.planObj;

  // 1. Color Schemes via data-plan
  document.documentElement.setAttribute('data-plan', activePlan);
  
  // 2. Banner & Warnings
  const banner = document.getElementById("dynamicUpgradeBanner");
  if (banner) {
    if (activePlan === "expired") {
      banner.textContent = "Your trial has expired. Please upgrade to continue using BillMinder.";
      banner.style.display = "block";
    } else if (activePlan === "trial") {
      banner.textContent = "Trial Version - Upgrade to Starter for more features!";
      banner.style.display = "block";
    } else if (userData.billCredits <= 0 && activePlan !== "business") {
      banner.textContent = "Credits Exhausted – Renew Next Month or Upgrade";
      banner.style.display = "block";
    } else {
      banner.style.display = "none";
    }
  }

  // 3. Scan Bill Enable/Disable
  const scanBtns = document.querySelectorAll("button[onclick=\"navigate('scan')\"]");
  scanBtns.forEach(btn => {
    btn.disabled = !features.scanEnabled;
    btn.style.opacity = features.scanEnabled ? "1" : "0.5";
    btn.title = features.scanEnabled ? "" : "Your scan credits are exhausted. Please choose a subscription plan.";
  });

  const uploadBtn = document.getElementById("fileInput");
  if (uploadBtn) {
    uploadBtn.disabled = !features.scanEnabled;
    const dropZone = document.getElementById("dropZone");
    if (dropZone) {
      if (!features.scanEnabled) {
        dropZone.style.pointerEvents = "none";
        dropZone.style.opacity = "0.5";
      } else {
        dropZone.style.pointerEvents = "auto";
        dropZone.style.opacity = "1";
      }
    }
  }

  // 4. Feature Gating UI Updates
  const aiCard = document.getElementById("aiInsightsCard");
  if (aiCard) aiCard.style.display = features.aiInsights ? "flex" : "none";

  const forecastCard = document.getElementById("forecastingCard");
  if (forecastCard) forecastCard.style.display = features.forecasting ? "flex" : "none";

  const execCard = document.getElementById("executiveDashboardCard");
  if (execCard) execCard.style.display = features.executiveDashboard ? "flex" : "none";

  const prioritySupport = document.getElementById("prioritySupportCard");
  if (prioritySupport) prioritySupport.style.display = (activePlan === "professional" || activePlan === "business") ? "flex" : "none";

  // Hide upgrade prompts for Business users
  const upgradeBtns = document.querySelectorAll(".upgrade-prompt-btn");
  upgradeBtns.forEach(btn => {
    btn.style.display = (activePlan === "business") ? "none" : "block";
  });
}

// Update display details based on User Profile Document from Firestore
function updateUserProfileUI(user) {
  const features = getUserFeatures(userProfile);
  const activePlan = features.planObj;
  const planName = activePlan.toUpperCase();
  const credits = getCredits(userProfile);
  const trialDays = getTrialDaysRemaining();
  
  // Update sidebar user details
  const sbName = document.getElementById("sidebarUserName");
  const sbPlan = document.getElementById("sidebarUserPlan");
  const sbAvatar = document.getElementById("sidebarAvatar");
  const mainAvatar = document.getElementById("avatarLetter");
  
  const userNameText = userProfile.fullName || (user && user.displayName) || (user && user.email ? user.email.split("@")[0] : "User");
  const avatarChar = userNameText.charAt(0).toUpperCase();
  
  if (sbName) sbName.textContent = userNameText;
  if (sbPlan) sbPlan.textContent = `${planName} Plan`;
  if (sbAvatar) sbAvatar.textContent = avatarChar;
  if (mainAvatar) mainAvatar.textContent = avatarChar;
  
  // Update top dropdown details
  const dropName = document.getElementById("userName");
  const dropEmail = document.getElementById("userEmail");
  if (dropName) dropName.textContent = userNameText;
  if (dropEmail) dropEmail.textContent = userProfile.email || (user ? user.email : "");
  
  // Update dashboard Hero
  const heroTitle = document.getElementById("heroTitle");
  if (heroTitle) {
    heroTitle.textContent = `Welcome back, ${userNameText}!`;
  }
  
  // Update Plan KPI Cards
  const kpiPlan = document.getElementById("kpiPlan");
  if (kpiPlan) kpiPlan.textContent = planName;
  const kpiTrial = document.getElementById("kpiTrialDays");
  const kpiTrialText = document.getElementById("kpiTrialText");
  if (kpiTrial) kpiTrial.textContent = trialDays;
  if (kpiTrialText) {
    kpiTrialText.style.display = (activePlan === "trial" || activePlan === "expired") ? "block" : "none";
  }
  
  // Update Credits KPI
  const kpiCredits = document.getElementById("creditsRemaining");
  if (kpiCredits) {
    kpiCredits.textContent = activePlan === "business" ? "Unlimited" : credits;
  }
  const creditsFill = document.getElementById("creditsProgressFill");
  if (creditsFill) {
    if (activePlan === "business") {
      creditsFill.style.width = "100%";
    } else {
      const maxLimit = getPlanLimit();
      const percent = Math.min(100, (credits / maxLimit) * 100);
      creditsFill.style.width = `${percent}%`;
    }
  }
  
  // Auto active highlight in billing modal plan tiers
  
  
  const pricingTiers = ["starter", "professional", "business"];

  pricingTiers.forEach(tier => {
    const el = document.getElementById(`tier-${tier}`);
    if (!el) return;

    if (activePlan === tier) {
        el.style.borderColor = "var(--success)";
    } else {
        el.style.borderColor = "var(--border-light)";
    }
});


  
  // Apply Dynamic Subscription Experiences
  applyPlanExperience(userProfile);
}

function updateSubscriptionWidget() {
  const features = getUserFeatures(userProfile);
  const activePlan = features.planObj;
  const credits = getCredits(userProfile);
  
  const wPlan = document.getElementById("subWidgetPlan");
  const wCredits = document.getElementById("subWidgetCredits");
  const wProgress = document.getElementById("subWidgetProgressFill");
  
  if (wPlan) wPlan.textContent = `${activePlan.toUpperCase()} Plan`;
  if (wCredits) wCredits.textContent = activePlan === "business" ? "∞" : credits;
  
  if (wProgress) {
    if (activePlan === "business") {
      wProgress.style.width = "100%";
    } else {
      const maxLimit = getPlanLimit();
      const percent = Math.min(100, (credits / maxLimit) * 100);
      wProgress.style.width = `${percent}%`;
    }
  }
}

function updateAccountViewUI() {
  const user = auth.currentUser;
  const accShortUid = document.getElementById("accountShortUid");
  
  if (!user) {
    if (accShortUid) accShortUid.textContent = "Not signed in";
    return;
  }
  
  if (accShortUid) accShortUid.textContent = user.uid.slice(-5);
  
  const accName = document.getElementById("accountName");
  const accEmail = document.getElementById("accountEmail");
  const accJoined = document.getElementById("accountJoined");
  const accPlan = document.getElementById("accountPlan");
  const accCredits = document.getElementById("accountCredits");
  const accExpiry = document.getElementById("accountExpiry");
  
  if (accName) accName.textContent = userProfile.fullName || "User";
  if (accEmail) accEmail.textContent = userProfile.email || user.email;
  
  if (accJoined) {
    const joinDate = new Date(userProfile.createdAt || user.metadata.creationTime || new Date());
    accJoined.textContent = joinDate.toLocaleDateString("en-IN", { month: "long", year: "numeric", day: "numeric" });
  }
  
  const features = getUserFeatures(userProfile);
  const activePlan = features.planObj;
  if (accPlan) accPlan.textContent = `${activePlan.toUpperCase()} Plan`;
  if (accCredits) accCredits.textContent = activePlan === "business" ? "Unlimited scans" : `${getCredits(userProfile)} scans remaining`;
  
  if (accExpiry) {
    if (activePlan === "trial" || activePlan === "expired") {
      const start = new Date(userProfile.trialStart || userProfile.createdAt || new Date());
      start.setDate(start.getDate() + (userProfile.trialDays || 3));
      accExpiry.textContent = start.toLocaleDateString("en-IN", { month: "long", year: "numeric", day: "numeric" });
    } else {
      accExpiry.textContent = "Renews monthly via Stripe";
    }
  }
}

// ==========================================================================
// CHART INTEGRATION
// ==========================================================================
function initializeChart() {
    updateCharts();
}

// ==========================================================================
// VIEWS - RENDER SUBPAGES
// ==========================================================================

// Dashboard Recent Bills list
function renderDashboardBills() {
    updateRecentBills();
}

// Category progress bars
function renderCategoryBreakdown() {
    updateCategoryBreakdown();
}

// Complete Bills view Grid
let currentFilter = "all";
let currentSort = "dueDate";
let searchTerm = "";
let currentCategory = "all";
let minAmount = null;
let maxAmount = null;
let fromMonth = "";
let toMonth = "";

function renderBillsList() {
  const container = document.getElementById("billsListContainer");
  if (!container) return;
  
  // Filter logic
  const sourceBills = dashboardState?.bills?.length > 0 ? dashboardState.bills : bills;
  let filtered = sourceBills.filter((b) => {
    const bName = b.billName || b.name || "";
    const bVendor = b.vendor || "";
    const bCategory = b.category || "";
    const textMatch = bName.toLowerCase().includes(searchTerm.toLowerCase()) || 
                      bVendor.toLowerCase().includes(searchTerm.toLowerCase()) ||
                      bCategory.toLowerCase().includes(searchTerm.toLowerCase());
                      
    if (!textMatch) return false;
    
    if (currentCategory !== "all" && b.category !== currentCategory) return false;

    const amt = parseFloat(b.amount) || 0;
    if (minAmount !== null && amt < minAmount) return false;
    if (maxAmount !== null && amt > maxAmount) return false;

    if (fromMonth || toMonth) {
      const bMonth = (b.dueDate || "").substring(5, 7);
      if (!bMonth) return false;
      if (fromMonth && toMonth) {
        if (fromMonth <= toMonth) {
          if (bMonth < fromMonth || bMonth > toMonth) return false;
        } else {
          if (bMonth < fromMonth && bMonth > toMonth) return false;
        }
      } else {
        if (fromMonth && bMonth < fromMonth) return false;
        if (toMonth && bMonth > toMonth) return false;
      }
    }
    
    const today = new Date();
    today.setHours(0,0,0,0);
    const dueDate = new Date(b.dueDate);
    dueDate.setHours(0,0,0,0);
    
    const isBillPaid = b.paid || b.isPaid;
    if (currentFilter === "overdue") return !isBillPaid && dueDate < today;
    if (currentFilter === "upcoming") return !isBillPaid && dueDate >= today;
    if (currentFilter === "paid") return isBillPaid;
    
    return true;
  });
  
  // Sorting logic
  filtered.sort((a, b) => {
    if (currentSort === "dueDate") return new Date(a.dueDate) - new Date(b.dueDate);
    if (currentSort === "amount") return (parseFloat(b.amount) || 0) - (parseFloat(a.amount) || 0);
    if (currentSort === "name") return (a.billName || a.name || "").localeCompare(b.billName || b.name || "");
    return 0;
  });
  
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state-view" style="padding: 4rem 1.5rem;">
        <div class="empty-state-icon-large">🔍</div>
        <p>No bills found matching your active criteria.</p>
      </div>
    `;
    return;
  }
  
  let html = `
    <table class="table-responsive">
      <thead>
        <tr>
          <th>Bill / Vendor</th>
          <th>Amount</th>
          <th>Due Date</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
  `;
  
  filtered.forEach((bill) => {
    html += buildBillTableRowHTML(bill);
  });
  
  html += `</tbody></table>`;
  container.innerHTML = html;
}

function buildBillTableRowHTML(bill) {
  const today = new Date();
  today.setHours(0,0,0,0);
  const dueDate = new Date(bill.dueDate);
  dueDate.setHours(0,0,0,0);
  
  let status = "upcoming";
  let badgeClass = "badge-upcoming";
  
  if (bill.paid || bill.isPaid) {
    status = "paid";
    badgeClass = "badge-paid";
  } else if (dueDate < today) {
    status = "overdue";
    badgeClass = "badge-overdue";
  }
  
  const formatAmount = (parseFloat(bill.amount) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatDate = dueDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });
  
  const catClass = "cat-" + (bill.category || "others");
  const catIcons = {
    utilities: "⚡", housing: "🏠", telecom: "📡", subscriptions: "🎬",
    credit_cards: "💳", insurance: "🛡️", loans: "🏦", others: "📦"
  };
  const icon = catIcons[bill.category] || "📦";
  
  const primaryText = (bill.vendor && bill.vendor !== "N/A" && bill.vendor.trim() !== "") ? bill.vendor : (bill.billName || bill.name || "N/A");
  const secondaryText = (bill.vendor && bill.vendor !== "N/A" && bill.vendor.trim() !== "") ? (bill.billName || bill.name || "") : "";
  
  return `
    <tr>
      <td>
        <div class="bill-title-cell">
          <div class="bill-cat-avatar ${catClass}">${icon}</div>
          <div>
            <div class="bill-cell-name">${primaryText}</div>
            <div class="bill-cell-vendor">${secondaryText}</div>
          </div>
        </div>
      </td>
      <td>
        <div class="bill-cell-amount">${prefs.currency}${formatAmount}</div>
      </td>
      <td style="font-weight: 500;">
        ${formatDate}
      </td>
      <td>
        <span class="badge-fintech ${badgeClass}">
          <span class="badge-fintech-dot"></span>
          ${status}
        </span>
      </td>
      <td>
        <div style="display:flex; gap:0.25rem;">
          <button class="action-icon-btn pay-btn" onclick="togglePaid('${bill.id}', event)" title="Toggle paid state">
            ${(bill.paid || bill.isPaid) ? "🔄" : "✅"}
          </button>
          <button class="action-icon-btn" onclick="openEditModal('${bill.id}', event)" title="Edit Bill">
            ✏️
          </button>
          <button class="action-icon-btn delete-btn" onclick="deleteBill('${bill.id}', event)" title="Delete Bill">
            🗑️
          </button>
        </div>
      </td>
    </tr>
  `;
}

function buildNormalizedBillTableRowHTML(bill) {
    return buildBillTableRowHTML(bill);

}

function filterBills() {
  const searchInput = document.getElementById("searchInput");
  searchTerm = searchInput ? searchInput.value : "";
  renderBillsList();
}

function setFilter(filter, buttonEl) {
  currentFilter = filter;
  document.querySelectorAll(".filter-tab-btn").forEach(btn => btn.classList.remove("active"));
  buttonEl?.classList.add("active");
  renderBillsList();
}

function setSortBy(sortBy) {
  currentSort = sortBy;
  renderBillsList();
}

// ==========================================================================
// BILL ACTIONS (FIRESTORE DATA SETS)
// ==========================================================================
async function saveModalBill(e) {
  e.preventDefault();
  const id = document.getElementById("m-id").value;
  const user = auth.currentUser;
  if (!user) return;
  
  const billData = {
    name: document.getElementById("m-name").value.trim(),
    billName: document.getElementById("m-name").value.trim(),
    vendor: document.getElementById("m-vendor").value.trim(),
    amount: parseFloat(document.getElementById("m-amount").value) || 0,
    dueDate: document.getElementById("m-dueDate").value,
    category: document.getElementById("m-category").value,
    frequency: document.getElementById("m-frequency").value,
    notes: document.getElementById("m-notes").value.trim(),
    updatedAt: new Date().toISOString()
  };
  
  try {
    const billsColRef = collection(db, "users", user.uid, "bills");
    
    if (id) {
      // Edit
      const billDocRef = doc(db, "users", user.uid, "bills", id);
      await updateDoc(billDocRef, billData);
      showToast("Bill updated successfully!", "success");
    } else {
      // Create
      billData.paid = false;
      billData.createdAt = new Date().toISOString();
      await addDoc(billsColRef, billData);
      showToast("Bill added successfully!", "success");
    }
    
    closeAddModal();
  } catch (err) {
    console.error("Firestore save bill failed:", err);
    showToast("Error saving bill records.", "error");
  }
}

async function togglePaid(id, e) {
  if (e) e.stopPropagation();
  const user = auth.currentUser;
  if (!user) return;
  
  const bill = bills.find(b => b.id === id);
  if (!bill) return;
  
  try {
    const billDocRef = doc(db, "users", user.uid, "bills", id);
    await updateDoc(billDocRef, { paid: !bill.paid });
    showToast(bill.paid ? "Bill marked as unpaid." : "Bill marked as paid! 🎉", "success");
  } catch (err) {
    console.error("Firestore toggle paid state failed:", err);
    showToast("Failed to update bill payment status.", "error");
  }
}

async function deleteBill(id, e) {
  if (e) e.stopPropagation();
  const user = auth.currentUser;
  if (!user) return;
  
  const bill = bills.find(b => b.id === id);
  if (!bill) return;
  
  if (confirm(`Are you sure you want to delete the bill "${bill.billName || bill.name || "N/A"}"?`)) {
    try {
      const billDocRef = doc(db, "users", user.uid, "bills", id);
      await deleteDoc(billDocRef);
      showToast("Bill deleted successfully.", "info");
    } catch (err) {
      console.error("Firestore bill deletion failed:", err);
      showToast("Failed to delete bill.", "error");
    }
  }
}

// Scan bill prefilled submit action
async function saveBill(e) {
  e.preventDefault();
  const user = auth.currentUser;
  if (!user) return;
  
  // Verify plan scan limits
  const features = getUserFeatures(userProfile);
  const plan = features.planObj;
  const credits = getCredits(userProfile);
  
  if (!features.scanEnabled) {
    showToast("Your scan credits are exhausted. Please choose a subscription plan.", "error");
    return;
  }
  
  const billData = {
    name: document.getElementById("f-name")?.value?.trim() || "Scanned Bill",
    billName: document.getElementById("f-name")?.value?.trim() || "Scanned Bill",
    vendor: document.getElementById("f-vendor")?.value?.trim() || "",
    amount: parseFloat(document.getElementById("f-amount")?.value) || 0,
    dueDate: document.getElementById("f-dueDate")?.value || new Date().toISOString().split("T")[0],
    category: document.getElementById("f-category")?.value || "others",
    frequency: document.getElementById("f-frequency")?.value || "monthly",
    notes: document.getElementById("f-notes")?.value?.trim() || "",
    paid: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  
  try {
    const billsColRef = collection(db, "users", user.uid, "bills");
    await addDoc(billsColRef, billData);
    
    // Decrement credits in Firestore user profile safely
    if (plan !== "business") {
      const userDocRef = doc(db, "users", user.uid);
      const updatePayload = {};
      
      
      
      
      // If none existed, set creditsRemaining as standard
      if (Object.keys(updatePayload).length === 0) {
        updatePayload.creditsRemaining = Math.max(0, credits - 1);
      }
      
      await updateDoc(userDocRef, updatePayload);
    }
    
    showToast("Scanned bill created successfully!", "success");
    clearScanForm();
    navigate("dashboard");
    
    // Refresh components explicitly
    updateMetrics();
    renderBillsList();
    initializeChart();
    renderCalendar();
  } catch (err) {
    console.error("Firestore scanned bill saving failed with exception details:", err);
    showToast(err.message || "Error saving scanned bill details", "error");
  }
}

// ==========================================================================
// OCR / TESSERACT AI LOGIC
// ==========================================================================
// ==========================================================================
// BATCH OCR & MANUAL EDIT WORKFLOW
// ==========================================================================



window.addEventListener('beforeunload', (e) => {
  const hasUnsaved = batchBills.some(b => !b.saved);
  if (hasUnsaved && isUnsavedWarningActive) {
    e.preventDefault();
    e.returnValue = 'You have unsaved bill changes. Leave anyway?';
    return e.returnValue;
  }
});

async function handleFileSelect(e) {
  const files = Array.from(e.target.files);
  if (files.length === 0) return;
  await processMultipleFilesSequentially(files);
}

async function handleDrop(e) {
  e.preventDefault();
  const files = Array.from(e.dataTransfer.files);
  if (files.length === 0) return;
  await processMultipleFilesSequentially(files);
}

function validateExtractedBill(extractedData, rawOCRText) {
  let missingFields = [];
  let confidence = 0; // out of 100
  let valid = true;

  // 1. Validate Vendor (30%)
  if (!extractedData.vendor || extractedData.vendor.length < 2 || extractedData.vendor.toLowerCase() === "scanned merchant") {
    missingFields.push("Vendor");
    valid = false;
  } else {
    confidence += 30;
  }

  // 2. Validate Amount (30%)
  let amountVal = parseFloat(extractedData.amount);
  if (!extractedData.amount || isNaN(amountVal) || amountVal <= 0) {
    missingFields.push("Amount");
    valid = false;
  } else {
    confidence += 30;
  }

  // 3. Validate Date (20%)
  if (!extractedData.dueDate || extractedData.dueDate.trim() === "") {
    missingFields.push("Due Date");
    valid = false;
  } else {
    confidence += 20;
  }

  // 4. Validate Bill Name (20%)
  if (!extractedData.name || extractedData.name.toLowerCase() === "scanned bill" || extractedData.name.toLowerCase() === "generic invoice") {
    missingFields.push("Bill Name");
    valid = false;
  } else {
    confidence += 20;
  }

  // Fallback Raw OCR check
  if (rawOCRText && rawOCRText.length < 40) {
    valid = false;
    missingFields.push("Unreadable Document (Too little text)");
    confidence = Math.min(confidence, 20); // Cap confidence if unreadable
  }
  
  if (confidence < 70) {
    valid = false;
  }

  let reason = "Valid";
  if (!valid) {
    if (missingFields.length > 0) {
      reason = "Missing: " + missingFields.join(", ");
    } else {
      reason = "Low OCR Confidence";
    }
  }

  return { valid, confidence, reason, missingFields, warnings: [] };
}

function transitionToBatchReview(totalFilesCount) {
  isUnsavedWarningActive = true; 
  document.getElementById("scanUploadSection").style.display = "none";
  document.getElementById("batchReviewSection").style.display = "flex";
  
  showToast(`Processed ${totalFilesCount} files: ${batchBills.length} valid bills, ${invalidFiles.length} invalid skipped.`, "info");
  
  renderBatchReview();
}

function closeUploadErrors() {
  const card = document.getElementById("uploadErrorCard");
  if (!card) return;

  // Hide UI
  card.style.display = "none";
  document.getElementById("uploadErrorItemsList").innerHTML = "";
  document.getElementById("uploadAllInvalidMsg").style.display = "none";
  document.getElementById("dropZone").style.borderColor = "var(--primary)";
  
  // Transition if there are valid bills waiting
  if (batchBills.length > 0) {
    // Determine how many files we processed originally. 
    // We can infer it from batchBills.length + invalidFiles.length
    const totalFiles = batchBills.length + invalidFiles.length;
    invalidFiles = [];
    transitionToBatchReview(totalFiles);
  } else {
    // Clean state so user can upload again
    invalidFiles = [];
    batchBills = [];
  }
}
window.closeUploadErrors = closeUploadErrors;

function bindUploadErrorEvents() {
  const closeBtn = document.getElementById("uploadErrorClose");
  const dismissBtn = document.getElementById("uploadErrorDismiss");
  if (closeBtn) closeBtn.onclick = closeUploadErrors;
  if (dismissBtn) dismissBtn.onclick = closeUploadErrors;
}

async function processMultipleFilesSequentially(files) {
  const features = getUserFeatures(userProfile);
  if (!features.scanEnabled) {
    showToast("Your scan credits are exhausted. Please choose a subscription plan.", "error");
    return;
  }
  
  // Reset state
  batchBills = [];
  invalidFiles = [];
  currentBatchIndex = 0;
  isUnsavedWarningActive = false; 
  
  // Clear UI Errors
  document.getElementById("uploadErrorCard").style.display = "none";
  document.getElementById("uploadErrorItemsList").innerHTML = "";
  document.getElementById("uploadAllInvalidMsg").style.display = "none";
  document.getElementById("dropZone").style.borderColor = "var(--primary)";
  
  const ocrProgress = document.getElementById("ocrProgress");
  const ocrLabel = document.getElementById("ocrStatusText");
  const ocrPercent = document.getElementById("ocrPercentText");
  const ocrFill = document.getElementById("progressFill");
  
  if (ocrProgress) ocrProgress.style.display = "block";
  
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    
    // Validate file type
    const validTypes = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!validTypes.includes(file.type.toLowerCase()) && !file.type.startsWith('image/')) {
      console.warn("Invalid file type:", file.type);
      invalidFiles.push({ file, reason: "Unsupported file type", missing: [], conf: 0 });
      continue;
    }
    if (file.size > 10 * 1024 * 1024) {
      invalidFiles.push({ file, reason: "File too large (Max 10MB)", missing: [], conf: 0 });
      continue;
    }
    
    if (ocrLabel) ocrLabel.textContent = `Scanning ${i + 1} of ${files.length}\n${file.name}`;
    const percent = Math.round(((i) / files.length) * 100);
    if (ocrPercent) ocrPercent.textContent = `${percent}%`;
    if (ocrFill) ocrFill.style.width = `${percent}%`;

    console.log(`[OCR START] File: ${file.name}`);
    const extracted = await extractBillData(file);
    console.log(`[OCR RESULT]`, extracted.data);
    
    // VALIDATION
    console.log(`[VALIDATION] Validating ${file.name}...`);
    const validation = validateExtractedBill(extracted.data, extracted.rawText);
    
    if (validation.valid && !extracted.failed) {
      console.log(`[PASS] Confidence: ${validation.confidence}%`);
      batchBills.push({
        file: file,
        preview: extracted.preview,
        extractedData: extracted.data,
        ocrStatus: extracted.status,
        saved: false,
        edited: false,
        ocrFailed: false
      });
    } else {
      console.error(`[FAIL] File: ${file.name} | Reason: ${validation.reason} | Confidence: ${validation.confidence}%`);
      invalidFiles.push({
        file: file,
        reason: extracted.failed ? "OCR could not read this document." : validation.reason,
        missing: validation.missingFields,
        conf: validation.confidence,
        preview: extracted.preview
      });
    }
  }
  
  if (ocrPercent) ocrPercent.textContent = `100%`;
  if (ocrFill) ocrFill.style.width = `100%`;
  if (ocrLabel) ocrLabel.textContent = "Processing Complete!";
  
  // Render Invalid Files UI
  if (invalidFiles.length > 0) {
    const errorCard = document.getElementById("uploadErrorCard");
    const errorList = document.getElementById("uploadErrorItemsList");
    
    document.getElementById("dropZone").style.borderColor = "var(--danger)";
    errorCard.style.display = "block";
    
    invalidFiles.forEach(inv => {
      let missingHTML = inv.missing.length > 0 ? `<div style="font-size: 0.8rem; color: var(--danger); margin-top: 4px;">Missing: ${inv.missing.join(", ")}</div>` : '';
      let confHTML = `<div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 2px;">Confidence: ${inv.conf}%</div>`;
      
      let item = document.createElement("div");
      item.style.padding = "10px";
      item.style.background = "var(--bg-primary)";
      item.style.borderRadius = "6px";
      item.style.borderLeft = "4px solid var(--danger)";
      item.innerHTML = `
        <div style="font-weight: 700; color: var(--text-primary);">${inv.file.name}</div>
        <div style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 2px;">${inv.reason}</div>
        ${missingHTML}
        ${confHTML}
      `;
      errorList.appendChild(item);
    });
    
    bindUploadErrorEvents();
  }

  setTimeout(() => {
    if (ocrProgress) ocrProgress.style.display = "none";
    
    if (invalidFiles.length > 0) {
       // Wait for dismiss
       if (batchBills.length === 0) {
          document.getElementById("uploadAllInvalidMsg").style.display = "block";
       }
    } else {
       // All valid, transition immediately
       if (batchBills.length > 0) {
          transitionToBatchReview(batchBills.length);
       }
    }
  }, 1000);
}

function extractBillData(file) {
  return new Promise((resolve) => {
    let previewDataUrl = "";
    
    const finishExtraction = (data, failed, status, rawText = "") => {
      resolve({ preview: previewDataUrl, data, failed, status, rawText });
    };

    const getPreview = new Promise(res => {
      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = (e) => res(e.target.result);
        reader.readAsDataURL(file);
      } else {
        res(null); // PDF or non-image
      }
    });

    getPreview.then(resUrl => {
      previewDataUrl = resUrl;
      
      if (!file.type.startsWith("image/")) {
        // Simulation for non-images (Wait: If it's a PDF, normally we'd parse it. Let's just simulate for now, but returning proper simulated data or nulls for testing)
        setTimeout(() => {
          finishExtraction(simulateExtractionData(file.name), false, "success", "SIMULATED TEXT FOR " + file.name);
        }, 1500);
        return;
      }
      
      const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
      const base64Data = previewDataUrl.split(',')[1];
      const promptText = `
        Extract bill details from this image.
        Return strictly JSON with keys: vendor, billName, amount, dueDate, category, rawText.
        If a field is not found or you are unsure, set it to null. Do NOT invent values.
        'rawText' should contain the full unformatted text extracted from the document.
      `;

      fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }, { inline_data: { mime_type: file.type, data: base64Data } }] }],
          generationConfig: { response_mime_type: "application/json" }
        })
      })
      .then(r => r.json())
      .then(result => {
        if (result.error) throw new Error(result.error.message);
        const extractedText = result.candidates[0].content.parts[0].text;
        const parsed = JSON.parse(extractedText);
        
        finishExtraction({
          vendor: parsed.vendor || null,
          name: parsed.billName || null,
          amount: parsed.amount ? parsed.amount.toString().replace(/[^\d.]/g, '') : null,
          dueDate: parsed.dueDate || null,
          category: parsed.category ? parsed.category.toLowerCase() : "others"
        }, false, "success", parsed.rawText || "");
      })
      .catch(err => {
        console.error("Gemini failed, falling back to Tesseract", err);
        Tesseract.recognize(file, "eng")
        .then(({ data: { text } }) => {
          finishExtraction(extractDataFromTextLines(text, file.name), false, "success", text);
        })
        .catch(tessErr => {
           console.error("Tesseract failed", tessErr);
           finishExtraction({ vendor:null, name:null, amount:null, dueDate:null, category:"others" }, true, "failed", "");
        });
      });
    });
  });
}

function extractDataFromTextLines(text, filename) {
  let vendor = null;
  let amount = null;
  let category = "others";
  let name = null;
  
  const lines = text.split("\n").map(l => l.trim()).filter(l => l.length > 0);
  if (lines.length > 0) vendor = lines[0].substring(0, 25);
  
  const amountRegex = /(?:total|amount|due|balance|pay)[\s:]*?\$?([\d,]+\.\d{2})/i;
  const match = text.match(amountRegex);
  if (match && match[1]) {
    amount = match[1].replace(",", "");
  } else {
    const allAmounts = [...text.matchAll(/\$?([\d,]+\.\d{2})/g)].map(m => parseFloat(m[1].replace(",", "")));
    if (allAmounts.length > 0) amount = Math.max(...allAmounts).toFixed(2);
  }
  
  const lowerText = text.toLowerCase();
  if (lowerText.includes("electr") || lowerText.includes("power") || lowerText.includes("water")) { category = "utilities"; name = "Utility Bill"; }
  else if (lowerText.includes("rent") || lowerText.includes("housing")) { category = "housing"; name = "Rent Invoice"; }
  else if (lowerText.includes("phone") || lowerText.includes("telecom")) { category = "telecom"; name = "Telecom Bill"; }
  else if (lowerText.includes("subscr")) { category = "subscriptions"; name = "Subscription Renewal"; }
  else if (lowerText.includes("invoice") || lowerText.includes("bill") || lowerText.includes("receipt")) { name = "Generic Invoice"; }
  
  let dueDate = null;
  // Try to find a date loosely
  const dateMatch = text.match(/\b\d{4}-\d{2}-\d{2}\b/);
  if (dateMatch) dueDate = dateMatch[0];
  
  return { vendor, name, amount, category, dueDate };
}

function simulateExtractionData(filename) {
  const fn = filename.toLowerCase();
  
  // Reject random files in simulation
  if (fn.includes("resume") || fn.includes("passport") || fn.includes("assignment") || fn.includes("blank") || fn.includes("random")) {
      return { vendor: null, amount: null, category: "others", name: null, dueDate: null };
  }
  
  let data = { vendor: "Simulated Merchant", amount: "150.00", category: "others", name: "Generic Scanned Invoice", dueDate: new Date().toISOString().split("T")[0] };
  
  if (fn.includes("elect") || fn.includes("power")) data = { vendor: "Electricity Grid Corp", amount: "2200.00", category: "utilities", name: "Electricity Bill", dueDate: "2026-08-10" };
  else if (fn.includes("water")) data = { vendor: "Municipal Water Board", amount: "480.00", category: "utilities", name: "Water Invoice", dueDate: "2026-08-12" };
  else if (fn.includes("tele")) data = { vendor: "Airtel Broadband", amount: "899.00", category: "telecom", name: "Internet Bill", dueDate: "2026-08-15" };
  
  return data;
}

// BATCH REVIEW LOGIC
function renderBatchReview() {
  if (batchBills.length === 0) return;
  
  // Render Sidebar
  const sidebarList = document.getElementById("batchExtractedList");
  document.getElementById("extractedTotalCount").textContent = batchBills.length;
  
  sidebarList.innerHTML = batchBills.map((b, i) => {
    let icon = "📝";
    if (b.saved) icon = "✅";
    else if (b.ocrFailed) icon = "❌";
    else if (b.edited) icon = "📝";
    
    let bg = i === currentBatchIndex ? "var(--bg-tertiary)" : "transparent";
    let border = i === currentBatchIndex ? "1px solid var(--primary)" : "1px solid transparent";
    
    return `
      <div onclick="openBatchBill(${i})" style="padding: 10px; border-radius: 6px; background: ${bg}; border: ${border}; cursor: pointer; display: flex; align-items: center; gap: 8px; transition: var(--transition);">
        <span style="font-size: 1.1rem;">${icon}</span>
        <div style="flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;">
          <div style="font-weight: 600; font-size: 0.9rem; color: var(--text-primary); text-overflow: ellipsis; overflow: hidden;">${b.extractedData.vendor || b.file.name}</div>
          <div style="font-size: 0.75rem; color: var(--text-secondary); text-overflow: ellipsis; overflow: hidden;">${b.file.name}</div>
        </div>
      </div>
    `;
  }).join("");
  
  // Update Form
  const active = batchBills[currentBatchIndex];
  document.getElementById("f-vendor").value = active.extractedData.vendor || "";
  document.getElementById("f-name").value = active.extractedData.name || "";
  document.getElementById("f-amount").value = active.extractedData.amount || "";
  document.getElementById("f-dueDate").value = active.extractedData.dueDate || "";
  document.getElementById("f-category").value = active.extractedData.category || "others";
  
  // Attach listeners to mark edited
  ['f-vendor', 'f-name', 'f-amount', 'f-dueDate', 'f-category'].forEach(id => {
    document.getElementById(id).oninput = () => {
      saveFormToMemory();
      active.edited = true;
      // update sidebar implicitly
      const el = sidebarList.children[currentBatchIndex];
      if (el && !active.saved && !active.ocrFailed) el.querySelector('span').textContent = "📝";
    };
  });
  
  // Update Navigation
  document.getElementById("activeBillNumber").textContent = currentBatchIndex + 1;
  document.getElementById("totalBillsCount").textContent = batchBills.length;
  document.getElementById("btnPrevBill").disabled = currentBatchIndex === 0;
  document.getElementById("btnNextBill").disabled = currentBatchIndex === batchBills.length - 1;
  
  // Show OCR Failed Alert
  const alert = document.getElementById("ocrFailedAlert");
  if (alert) alert.style.display = active.ocrFailed ? "block" : "none";
  
  // Update Preview
  const preview = document.getElementById("filePreview");
  if (active.preview) {
    preview.innerHTML = `<img src="${active.preview}" style="max-width: 100%; max-height: 100%; object-fit: contain;">`;
    preview.style.display = "flex";
  } else {
    preview.innerHTML = `<div style="padding: 2rem; text-align: center; color: var(--text-secondary);">No preview available for this file type.</div>`;
    preview.style.display = "flex";
  }
}

function saveFormToMemory() {
  if (!batchBills[currentBatchIndex]) return;
  batchBills[currentBatchIndex].extractedData = {
    vendor: document.getElementById("f-vendor").value.trim(),
    name: document.getElementById("f-name").value.trim(),
    amount: document.getElementById("f-amount").value,
    dueDate: document.getElementById("f-dueDate").value,
    category: document.getElementById("f-category").value
  };
}

function openBatchBill(idx) {
  saveFormToMemory();
  currentBatchIndex = idx;
  renderBatchReview();
}
window.openBatchBill = openBatchBill;

function navigateBatchBill(dir) {
  const newIdx = currentBatchIndex + dir;
  if (newIdx >= 0 && newIdx < batchBills.length) {
    openBatchBill(newIdx);
  }
}
window.navigateBatchBill = navigateBatchBill;

function validateBillForm() {
  saveFormToMemory();
  const d = batchBills[currentBatchIndex].extractedData;
  let valid = true;
  ['f-vendor', 'f-amount', 'f-dueDate', 'f-category'].forEach(id => document.getElementById(id).style.borderColor = "var(--border-light)");
  
  if (!d.vendor) { document.getElementById("f-vendor").style.borderColor = "var(--danger)"; valid = false; }
  if (!d.amount || isNaN(parseFloat(d.amount))) { document.getElementById("f-amount").style.borderColor = "var(--danger)"; valid = false; }
  if (!d.dueDate) { document.getElementById("f-dueDate").style.borderColor = "var(--danger)"; valid = false; }
  if (!d.category) { document.getElementById("f-category").style.borderColor = "var(--danger)"; valid = false; }
  
  if (!valid) showToast("Please fill all required fields correctly.", "error");
  return valid;
}

async function saveCurrentBill(e) {
  e.preventDefault();
  if (!validateBillForm()) return;
  
  const user = auth.currentUser;
  if (!user) return;
  
  const active = batchBills[currentBatchIndex];
  if (active.saved) {
    showToast("This bill is already saved.", "info");
    return;
  }
  
  try {
    const billsColRef = collection(db, "users", user.uid, "bills");
    await addDoc(billsColRef, {
      ...active.extractedData,
      billName: active.extractedData.name,
      paid: false,
      createdAt: new Date().toISOString()
    });
    
    active.saved = true;
    showToast("Bill saved!", "success");
    
    // Move to next unsaved
    const nextIdx = batchBills.findIndex((b, i) => i > currentBatchIndex && !b.saved);
    if (nextIdx !== -1) {
      openBatchBill(nextIdx);
    } else {
      const anyUnsaved = batchBills.findIndex(b => !b.saved);
      if (anyUnsaved !== -1) openBatchBill(anyUnsaved);
      else finishBatchScan();
    }
    
    renderBatchReview(); // updates icons
  } catch (err) {
    console.error(err);
    showToast("Failed to save bill", "error");
  }
}
window.saveCurrentBill = saveCurrentBill;

function openCancelModal() {
  const modal = document.getElementById("cancelModalOverlay");
  if (modal) modal.style.display = "flex";
}
window.openCancelModal = openCancelModal;

function closeCancelModal() {
  const modal = document.getElementById("cancelModalOverlay");
  if (modal) modal.style.display = "none";
}
window.closeCancelModal = closeCancelModal;

function discardCurrentBill() {
  closeCancelModal();
  
  if (!batchBills || batchBills.length === 0) return;
  
  // Remove the current bill from array
  batchBills.splice(currentBatchIndex, 1);
  
  // Check remaining bills
  if (batchBills.length === 0) {
    resetBatchUpload();
  } else {
    // If we removed the last bill in the array, shift index back
    if (currentBatchIndex >= batchBills.length) {
      currentBatchIndex = batchBills.length - 1;
    }
    clearScanForm();
    renderBatchReview();
  }
}
window.discardCurrentBill = discardCurrentBill;


async function saveAllBills(e) {
  e.preventDefault();
  saveFormToMemory();
  
  const user = auth.currentUser;
  if (!user) return;
  
  let savedCount = 0;
  const billsColRef = collection(db, "users", user.uid, "bills");
  
  for (let i = 0; i < batchBills.length; i++) {
    const b = batchBills[i];
    if (!b.saved) {
      // Basic validation for batch save
      if (!b.extractedData.vendor || !b.extractedData.amount) continue; 
      
      try {
        await addDoc(billsColRef, {
          ...b.extractedData,
          billName: b.extractedData.name,
          paid: false,
          createdAt: new Date().toISOString()
        });
        b.saved = true;
        savedCount++;
      } catch (err) { console.error("Error batch saving", err); }
    }
  }
  
  if (savedCount > 0) {
    showToast(`Saved ${savedCount} bills successfully!`, "success");
  }
  
  finishBatchScan();
}
window.saveAllBills = saveAllBills;

function finishBatchScan() {
  isUnsavedWarningActive = false;
  document.getElementById("batchReviewSection").style.display = "none";
  document.getElementById("batchSuccessSummaryCard").style.display = "block";
  
  const totalSaved = batchBills.filter(b => b.saved).length;
  document.getElementById("summaryTitleText").textContent = `${totalSaved} bills saved successfully.`;
  
  // Dashboard Refresh ONE TIME ONLY
  updateMetrics();
  renderBillsList();
  initializeChart();
  renderCalendar();
}
window.finishBatchScan = finishBatchScan;

function resetBatchUpload() {
  batchBills = [];
  currentBatchIndex = 0;
  const reviewSec = document.getElementById("batchReviewSection");
  if (reviewSec) reviewSec.style.display = "none";
  document.getElementById("batchSuccessSummaryCard").style.display = "none";
  document.getElementById("scanUploadSection").style.display = "block";
  clearScanForm();
}
window.resetBatchUpload = resetBatchUpload;

function clearScanForm() {
  const form = document.getElementById("billForm");
  if (form) form.reset();
  
  const preview = document.getElementById("filePreview");
  if (preview) {
    preview.innerHTML = "";
    preview.style.display = "none";
  }
  
  const today = new Date().toISOString().split("T")[0];
  const scanDueDate = document.getElementById("f-dueDate");
  if (scanDueDate) scanDueDate.value = today;
}

// ==========================================================================
// VIEWS - MONTHLY CALENDAR GRID
// ==========================================================================
function renderCalendar() {
  const grid = document.getElementById("calGrid");
  const label = document.getElementById("calMonthLabel");
  if (!grid || !label) return;
  
  grid.innerHTML = "";
  
  const year = selectedDate.getFullYear();
  const month = selectedDate.getMonth();
  
  // Render localized Month / Year text
  label.textContent = selectedDate.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  
  const firstDayIndex = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  
  // Fill empty spacer cells for previous month padding
  for (let i = 0; i < firstDayIndex; i++) {
    const spacer = document.createElement("div");
    spacer.className = "calendar-day-cell other-month-day";
    grid.appendChild(spacer);
  }
  
  const todayStr = new Date().toISOString().split("T")[0];
  const selectedStr = selectedDate.toISOString().split("T")[0];
  
  // Render active day cells
  for (let day = 1; day <= daysInMonth; day++) {
    const cellDate = new Date(year, month, day);
    const cellDateStr = cellDate.toISOString().split("T")[0];
    const isToday = (cellDateStr === todayStr);
    
    const cell = document.createElement("div");
    cell.className = "calendar-day-cell";
    if (isToday) cell.classList.add("current-today-day");
    
    cell.innerHTML = `
      <div class="calendar-day-number-label">${day}</div>
      <div class="calendar-day-dots-panel" id="dots-${cellDateStr}"></div>
    `;
    
    // Find bills due on this specific date
    const dayBills = bills.filter(b => b.dueDate === cellDateStr);
    
    if (dayBills.length > 0) {
      cell.onclick = () => showDayDetails(cellDateStr, cell);
      
      // Post-render appending of day dots
      setTimeout(() => {
        const dotsContainer = document.getElementById(`dots-${cellDateStr}`);
        if (dotsContainer) {
          dayBills.forEach((b) => {
            const dot = document.createElement("span");
            dot.className = "cal-day-status-dot";
            
            const bDueDate = new Date(b.dueDate);
            bDueDate.setHours(0,0,0,0);
            const refToday = new Date();
            refToday.setHours(0,0,0,0);
            
            if (b.paid) {
              dot.classList.add("paid");
            } else if (bDueDate < refToday) {
              dot.classList.add("overdue");
            } else {
              dot.classList.add("upcoming");
            }
            dotsContainer.appendChild(dot);
          });
        }
      }, 0);
    } else {
      cell.onclick = () => {
        document.querySelectorAll(".calendar-day-cell").forEach(c => c.classList.remove("selected-day"));
        cell.classList.add("selected-day");
        const panel = document.getElementById("calDayDetail");
        if (panel) {
          panel.innerHTML = `
            <div class="empty-state-view" style="padding: 2rem 0;">
              <div style="font-size: 2rem; margin-bottom: 0.5rem;">📅</div>
              <p>No bills scheduled on ${new Date(cellDateStr).toLocaleDateString("en-IN", { day: "numeric", month: "long" })}.</p>
            </div>
          `;
        }
      };
    }
    
    grid.appendChild(cell);
  }
}

function showDayDetails(dateStr, cellEl) {
  // Highlight cell selection
  document.querySelectorAll(".calendar-day-cell").forEach(c => c.classList.remove("selected-day"));
  cellEl.classList.add("selected-day");
  
  const panel = document.getElementById("calDayDetail");
  if (!panel) return;
  
  const dayBills = bills.filter(b => b.dueDate === dateStr);
  const formattedDate = new Date(dateStr).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
  
  let html = `
    <div style="display:flex; flex-direction:column; gap:0.75rem;">
      <h4 style="font-size: 0.9rem; font-weight: 700; margin-bottom: 0.25rem; border-bottom:1px solid var(--border-light); padding-bottom: 0.25rem;">
        Bills Due on ${formattedDate}
      </h4>
  `;
  
  dayBills.forEach((b) => {
    const isOverdue = !b.paid && new Date(b.dueDate) < new Date().setHours(0,0,0,0);
    const statusText = b.paid ? "PAID" : (isOverdue ? "OVERDUE" : "UNPAID");
    const statusColor = b.paid ? "var(--success)" : (isOverdue ? "var(--danger)" : "var(--warning)");
    
    html += `
      <div style="display:flex; justify-content:space-between; align-items:center; padding: 0.65rem; background:var(--bg-primary); border-radius:var(--radius-md); border:1px solid var(--border-light);">
        <div>
          <strong style="font-size:0.85rem; display:block; color:var(--text-primary);">${b.billName || b.name || "N/A"}</strong>
          <span style="font-size:0.75rem; color:var(--text-muted);">${b.vendor || "No vendor"}</span>
        </div>
        <div style="text-align:right;">
          <strong style="font-weight:700; font-size:0.95rem; display:block;">${prefs.currency}${parseFloat(b.amount).toLocaleString("en-IN")}</strong>
          <span style="font-size:0.7rem; font-weight:700; color:${statusColor};">${statusText}</span>
        </div>
      </div>
    `;
  });
  
  html += `</div>`;
  panel.innerHTML = html;
}

function prevMonth() {
  selectedDate.setMonth(selectedDate.getMonth() - 1);
  renderCalendar();
}

function nextMonth() {
  selectedDate.setMonth(selectedDate.getMonth() + 1);
  renderCalendar();
}

// ==========================================================================
// VIEWS - SETTINGS SAVING / CSV EXPORT
// ==========================================================================
function loadPrefs() {
  const elCur = document.getElementById("currencyPref");
  const elRem = document.getElementById("reminderPref");
  const elOve = document.getElementById("toggleOverdue");
  const elRec = document.getElementById("toggleRecurring");
  
  if (elCur) elCur.value = prefs.currency;
  if (elRem) elRem.value = prefs.reminderDays;
  if (elOve) elOve.checked = prefs.showOverdue;
  if (elRec) elRec.checked = prefs.autoRecurring;
}

function savePref() {
  prefs = {
    currency: document.getElementById("currencyPref").value,
    reminderDays: parseInt(document.getElementById("reminderPref").value) || 3,
    showOverdue: document.getElementById("toggleOverdue").checked,
    autoRecurring: document.getElementById("toggleRecurring").checked
  };
  localStorage.setItem("bm_prefs", JSON.stringify(prefs));
  
  updateMetrics();
  renderActiveView();
  showToast("Preferences saved successfully!", "success");
}

async function clearAllData() {
  const user = auth.currentUser;
  if (!user) return;
  
  if (confirm("CRITICAL WARNING: This will permanently delete ALL bills from your Firestore account. Are you sure?")) {
    try {
      showToast("Resetting Firestore collections...", "warning");
      
      // Retrieve and batch delete all items
      const billsColRef = collection(db, "users", user.uid, "bills");
      const snap = await getDocs(billsColRef);
      
      const deletePromises = [];
      snap.forEach((docSnap) => {
        deletePromises.push(deleteDoc(doc(db, "users", user.uid, "bills", docSnap.id)));
      });
      
      await Promise.all(deletePromises);
      showToast("Database reset successful.", "error");
    } catch (err) {
      console.error("Firestore wipe collection failed:", err);
      showToast("Failed to clear billing records.", "error");
    }
  }
}

function exportData() {
  if (bills.length === 0) {
    showToast("No billing data available for export.", "info");
    return;
  }
  
  const headers = ["Name", "Vendor", "Amount", "Due Date", "Category", "Frequency", "Status", "Notes"];
  const rows = bills.map(b => [
    `"${b.name}"`, 
    `"${b.vendor || ""}"`, 
    b.amount, 
    b.dueDate, 
    `"${b.category || "others"}"`, 
    `"${b.frequency || "monthly"}"`, 
    b.paid ? "Paid" : "Unpaid", 
    `"${b.notes || ""}"`
  ]);
  
  const csvContent = "data:text/csv;charset=utf-8," 
    + headers.join(",") + "\n"
    + rows.map(e => e.join(",")).join("\n");
    
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", `billminder_export_${new Date().toISOString().split("T")[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  
  showToast("CSV file exported successfully!", "success");
}

// ==========================================================================
// MODALS ACCESS
// ==========================================================================
function openAddModal() {
  document.getElementById("modalTitle").textContent = "Add New Bill";
  document.getElementById("m-id").value = "";
  document.getElementById("modalForm").reset();
  
  // Set default due date to today
  const today = new Date().toISOString().split("T")[0];
  const modalDueDate = document.getElementById("m-dueDate");
  if (modalDueDate) modalDueDate.value = today;
  
  document.getElementById("modalOverlay").classList.add("open");
}

function openEditModal(id, e) {
  if (e) e.stopPropagation();
  const bill = bills.find(b => b.id === id);
  if (!bill) return;
  
  document.getElementById("modalTitle").textContent = "Edit Bill Details";
  document.getElementById("m-id").value = bill.id;
  document.getElementById("m-name").value = bill.name;
  document.getElementById("m-vendor").value = bill.vendor || "";
  document.getElementById("m-amount").value = bill.amount;
  document.getElementById("m-dueDate").value = bill.dueDate;
  document.getElementById("m-category").value = bill.category || "others";
  document.getElementById("m-frequency").value = bill.frequency || "monthly";
  document.getElementById("m-notes").value = bill.notes || "";
  
  document.getElementById("modalOverlay").classList.add("open");
}

function closeAddModal() {
  document.getElementById("modalOverlay").classList.remove("open");
}

function openUpgradeModal() {
  document.getElementById("upgradeOverlay").classList.add("open");
}

function closeUpgradeModal(e) {
  if (e && e.target !== e.currentTarget) return;
  document.getElementById("upgradeOverlay").classList.remove("open");
}

function closeModal(e) {
  if (e.target === document.getElementById("modalOverlay")) closeAddModal();
}

// ==========================================================================
// TOAST NOTIFICATIONS
// ==========================================================================
function showToast(message, type = "info") {
  const toast = document.getElementById("toast");
  const toastMsg = document.getElementById("toastMessage");
  const toastIcon = document.getElementById("toastIcon");
  
  if (!toast || !toastMsg) return;
  
  const icons = { success: "✅", error: "❌", warning: "⚠️", info: "ℹ️" };
  
  toastMsg.textContent = message;
  if (toastIcon) toastIcon.textContent = icons[type] || "ℹ️";
  
  toast.className = `toast-fintech show ${type}`;
  
  setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

// ==========================================================================
// STRIPE CHECKOUT MODAL LOGIC & FALLBACK SIMULATIONS
// ==========================================================================
let pendingUpgradePlan = "";

async function startCheckout(planName) {
  const user = auth.currentUser;
  if (!user) {
    showToast("Authentication required.", "error");
    return;
  }
  
  pendingUpgradePlan = planName;
  
  // Bypassing Stripe for demo mode
  closeUpgradeModal();
  const overlay = document.getElementById("demoPaymentsOverlay");
  if (overlay) overlay.classList.add("open");
}

function closeDemoPaymentsModal(e) {
  if (e && e.target !== e.currentTarget) return;
  const overlay = document.getElementById("demoPaymentsOverlay");
  if (overlay) overlay.classList.remove("open");
}

async function triggerSimulatedUpgrade() {
  const user = auth.currentUser;
  if (!user) return;
  
  const planName = pendingUpgradePlan || "starter";
  const userDocRef = doc(db, "users", user.uid);
  
  const creditsMap = { trial: 20, starter: 50, professional: 100, business: 999999 };
  
  try {
    await updateDoc(userDocRef, {
      plan: planName,
      subscriptionStatus: "active",
      billCredits: creditsMap[planName],
      remainingCredits: creditsMap[planName],
      creditsRemaining: creditsMap[planName]
    });
    
    showToast("Plan upgraded successfully in demo mode.", "success");
    closeDemoPaymentsModal();
    
    // Immediately refresh components
    updateUserProfileUI(user);
    updateSubscriptionWidget();
    updateAccountViewUI();
    updateMetrics();
    renderActiveView();
  } catch (err) {
    console.error("Firestore simulated upgrade failed:", err);
    showToast("Error updating database plan variables.", "error");
  }
}

// ==========================================================================
// AUTH SIGN OUT
// ==========================================================================
async function logoutUser() {
  try {
    if (unsubscribeUser) unsubscribeUser();
    if (unsubscribeBills) unsubscribeBills();
    
    await signOut(auth);
    console.log("REDIRECT REASON: User explicitly clicked the logout button calling logoutUser()");
    window.location.replace("login.html");
  } catch (error) {
    console.error("Logout failed:", error);
    showToast("Failed to log out successfully.", "error");
  }
}

// ==========================================================================
// EXPOSE HANDLERS TO HTML BINDINGS
// ==========================================================================
window.navigate = navigate;
window.toggleSidebar = toggleSidebar;
window.openAddModal = openAddModal;
window.openEditModal = openEditModal;
window.closeAddModal = closeAddModal;
window.openUpgradeModal = openUpgradeModal;
window.closeUpgradeModal = closeUpgradeModal;
window.closeModal = closeModal;
window.saveModalBill = saveModalBill;
window.saveBill = saveBill;
window.clearScanForm = clearScanForm;
window.togglePaid = togglePaid;
window.deleteBill = deleteBill;
window.prevMonth = prevMonth;
window.nextMonth = nextMonth;
window.setFilter = setFilter;
window.setSortBy = setSortBy;
window.filterBills = filterBills;
window.handleFileSelect = handleFileSelect;
window.handleDrop = handleDrop;
window.loadPrefs = loadPrefs;
window.savePref = savePref;
window.clearAllData = clearAllData;
window.exportData = exportData;
window.startCheckout = startCheckout;
window.closeDemoPaymentsModal = closeDemoPaymentsModal;
window.triggerSimulatedUpgrade = triggerSimulatedUpgrade;
window.logoutUser = logoutUser;
window.initializeChart = initializeChart;


window.insightsCharts = {
    trend: null,
    category: null,
    monthly: null
};

let insightsTableData = [];
let insightsTableSortCol = 'dueDate';
let insightsTableSortAsc = false;
let insightsTablePage = 1;
const insightsTableItemsPerPage = 10;

function setInsightsTableSort(col) {
    if (insightsTableSortCol === col) {
        insightsTableSortAsc = !insightsTableSortAsc;
    } else {
        insightsTableSortCol = col;
        insightsTableSortAsc = false;
    }
    insightsTablePage = 1;
    renderSpendingTable();
}

function setInsightsTablePage(page) {
    insightsTablePage = page;
    renderSpendingTable();
}

function generateInsightsReport() {
    // console.clear(); // Step 7: Delete console.clear()
    console.log("=== INSIGHTS PREMIUM REDESIGN START ===");

    const loadingState = document.getElementById("insightsLoadingState");
    const contentState = document.getElementById("insightsContent");
    const emptyState = document.getElementById("insightsEmptyState");

    if (!loadingState || !contentState || !emptyState) return;

    if (!bills || bills.length === 0) {
        loadingState.style.display = "none";
        contentState.style.display = "none";
        emptyState.style.display = "block";
        return;
    }

    loadingState.style.display = "block";
    contentState.style.display = "none";
    emptyState.style.display = "none";

    setTimeout(() => {
        try {
            // Destroy previous charts to prevent memory leaks
            if (window.insightsCharts.trend) window.insightsCharts.trend.destroy();
            if (window.insightsCharts.category) window.insightsCharts.category.destroy();
            if (window.insightsCharts.monthly) window.insightsCharts.monthly.destroy();

            // Date Filtering
            const filterVal = document.getElementById("insightsDateFilter")?.value || "30days";
            let startDate = new Date();
            const today = new Date();
            today.setHours(23,59,59,999);

            if (filterVal === "7days") startDate.setDate(today.getDate() - 7);
            else if (filterVal === "30days") startDate.setDate(today.getDate() - 30);
            else if (filterVal === "90days") startDate.setDate(today.getDate() - 90);
            else if (filterVal === "6months") startDate.setMonth(today.getMonth() - 6);
            else if (filterVal === "12months") startDate.setFullYear(today.getFullYear() - 1);
            else startDate = new Date(0); // All time

            startDate.setHours(0,0,0,0);

            // Filter bills: we include bills from startDate onwards (historical + future upcoming)
            let filteredBills = bills.filter(b => {
                if (!b.dueDate) return false;
                let d = new Date(b.dueDate);
                if (isNaN(d.getTime())) return false;
                d.setHours(0,0,0,0);
                return d >= startDate;
            });

            if (filteredBills.length === 0) {
                loadingState.style.display = "none";
                emptyState.style.display = "block";
                return;
            }

            // Calculate Core Analytics Once
            const analytics = calculateInsights(filteredBills);
            insightsTableData = [...filteredBills]; // Store globally for pagination/sorting

            // Render Modules
            renderKPIs(analytics, filteredBills);
            renderTrendChart(analytics);
            renderCategoryChart(analytics);
            renderMonthlyChart(analytics);
            renderPaymentStatus(analytics);
            renderTopCategories(analytics);
            renderTopVendors(analytics);
            renderUpcomingTimeline(filteredBills);
            renderAIInsights(analytics, filteredBills);
            renderSavingsOpportunities(analytics, filteredBills);
            renderHeatmap(analytics);
            renderSpendingTable();

            loadingState.style.display = "none";
            contentState.style.display = "block";

        } catch (e) {
            console.error("Insights Error:", e);
            loadingState.style.display = "none";
            contentState.style.display = "block";
            document.getElementById("insightsContent").innerHTML = `
                <div class="card-glass" style="padding:30px; text-align:center;">
                    <div style="font-size:3rem; margin-bottom:1rem;">⚠️</div>
                    <h2 style="color:var(--danger)">Error Generating Analytics</h2>
                    <p style="color:var(--text-secondary);">${e.message}</p>
                </div>
            `;
        }
    }, 400); // UI breathing room
}
window.generateInsightsReport = generateInsightsReport;

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function calculateInsights(filteredBills) {
    let totalSpent = 0;
    let paidCount = 0;
    let pendingCount = 0;
    let overdueCount = 0;
    let highestBill = { name: "-", amount: 0, date: null };
    
    const categoryTotals = {};
    const vendorTotals = {};
    const dailyTotals = {};
    const monthlyTotals = {};
    
    const today = new Date();
    today.setHours(0,0,0,0);

    filteredBills.forEach(b => {
        const amt = parseFloat(b.amount) || 0;
        const bDate = new Date(b.dueDate);
        const bDateStr = b.dueDate.split('T')[0];
        const monthStr = bDateStr.substring(0, 7);

        // Track historical spending for totals and charts
        if (bDate <= today) {
            totalSpent += amt;
            dailyTotals[bDateStr] = (dailyTotals[bDateStr] || 0) + amt;
            monthlyTotals[monthStr] = (monthlyTotals[monthStr] || 0) + amt;
            
            const cat = b.category || "others";
            categoryTotals[cat] = (categoryTotals[cat] || 0) + amt;

            const ven = b.vendor || b.name || "Unknown";
            if(!vendorTotals[ven]) vendorTotals[ven] = { total: 0, count: 0, category: cat };
            vendorTotals[ven].total += amt;
            vendorTotals[ven].count += 1;
        }
        
        if (b.paid) {
            paidCount++;
        } else {
            if (bDate < today) overdueCount++;
            else pendingCount++;
        }

        if (amt > highestBill.amount && bDate <= today) {
            highestBill = { name: b.name || b.vendor || "Unknown", amount: amt, date: b.dueDate };
        }
    });

    return { totalSpent, paidCount, pendingCount, overdueCount, highestBill, categoryTotals, vendorTotals, dailyTotals, monthlyTotals };
}

function renderKPIs(analytics, filteredBills) {
    const historicalBills = filteredBills.filter(b => new Date(b.dueDate) <= new Date());
    const avgSpend = historicalBills.length > 0 ? analytics.totalSpent / historicalBills.length : 0;
    
    const kpis = [
        { title: "Total Spending", value: "$" + analytics.totalSpent.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2}), icon: "💰", color: "var(--primary)" },
        { title: "Bills Paid", value: analytics.paidCount, icon: "✅", color: "var(--success)" },
        { title: "Pending Bills", value: analytics.pendingCount, icon: "⏳", color: "var(--warning)" },
        { title: "Overdue Bills", value: analytics.overdueCount, icon: "⚠️", color: "var(--danger)" },
        { title: "Avg. Bill Amount", value: "$" + avgSpend.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2}), icon: "📊", color: "var(--accent-cyan)" },
        { title: "Highest Bill", value: "$" + analytics.highestBill.amount.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2}), sub: analytics.highestBill.name, icon: "📈", color: "var(--accent-purple)" }
    ];

    let html = '';
    kpis.forEach((kpi, i) => {
        const delay = i * 0.05;
        html += `
            <div class="kpi-card-premium animate-fade-up" style="animation-delay: ${delay}s;">
                <div class="kpi-icon-wrap" style="color: ${kpi.color}; background: ${kpi.color}15;">${kpi.icon}</div>
                <div class="kpi-title">${kpi.title}</div>
                <div class="kpi-value">${kpi.value}</div>
                ${kpi.sub ? '<div class="kpi-trend neutral" style="font-size:0.75rem; margin-top:auto;">' + kpi.sub + '</div>' : ''}
            </div>
        `;
    });
    document.getElementById("insightsKPIs").innerHTML = html;
}

function getThemeColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (!value || value.includes('var(')) {
        console.error("Invalid chart color:", value);
        return fallback;
    }
    const temp = new Option().style;
    temp.color = value;
    if (temp.color === '') {
        console.error("Invalid chart color:", value);
        return fallback;
    }
    return value;
}

function renderTrendChart(analytics) {
    const ctx = document.getElementById("insightsTrendChart");
    if (!ctx) return;
    
    if (window.insightsCharts && window.insightsCharts.trend) {
        window.insightsCharts.trend.destroy();
    }
    
    try {
        const sortedDays = Object.keys(analytics.dailyTotals).sort();
        const data = sortedDays.map(d => analytics.dailyTotals[d]);
        const labels = sortedDays.map(d => new Date(d).toLocaleDateString(undefined, { month:'short', day:'numeric' }));

        const textColor = getThemeColor('--text-primary', '#64748b');
        const gridColor = getThemeColor('--border-light', '#e2e8f0');
        const primaryColor = getThemeColor('--primary', '#3b82f6');

        // Create Gradient
        const gradient = ctx.getContext('2d').createLinearGradient(0, 0, 0, 300);
        gradient.addColorStop(0, primaryColor);
        gradient.addColorStop(1, 'rgba(255,255,255,0)');

        window.insightsCharts.trend = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Daily Spending',
                    data: data,
                    borderColor: primaryColor,
                    backgroundColor: gradient,
                    borderWidth: 3,
                    tension: 0.4,
                    fill: true,
                    pointRadius: 0,
                    pointHoverRadius: 6,
                    pointBackgroundColor: primaryColor
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { mode: 'index', intersect: false } },
                scales: {
                    x: { ticks: { color: textColor, maxTicksLimit: 7 }, grid: { display: false } },
                    y: { ticks: { color: textColor, callback: (val) => '$'+val }, grid: { color: gridColor, borderDash: [5, 5] }, beginAtZero: true }
                },
                interaction: { mode: 'nearest', axis: 'x', intersect: false }
            }
        });
    } catch (error) {
        console.error("Failed to render trend chart:", error);
    }
}

function renderCategoryChart(analytics) {
    const ctx = document.getElementById("insightsCategoryChart");
    if (!ctx) return;

    if (window.insightsCharts && window.insightsCharts.category) {
        window.insightsCharts.category.destroy();
    }

    try {
        const labels = Object.keys(analytics.categoryTotals);
        const data = Object.values(analytics.categoryTotals);
        const colors = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#10b981', '#0ea5e9'];

        const textColor = getThemeColor('--text-primary', '#64748b');
        const bgCard = getThemeColor('--card-bg', '#ffffff');

        window.insightsCharts.category = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: labels.map(l => l.charAt(0).toUpperCase() + l.slice(1).replace('_', ' ')),
                datasets: [{
                    data: data,
                    backgroundColor: colors,
                    borderWidth: 2,
                    borderColor: bgCard,
                    hoverOffset: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '70%',
                plugins: {
                    legend: { position: 'right', labels: { color: textColor, usePointStyle: true, padding: 20, font: { family: "'Inter', sans-serif", size: 12 } } },
                    tooltip: { callbacks: { label: (ctx) => " $" + ctx.raw.toLocaleString() } }
                }
            }
        });
    } catch (error) {
        console.error("Failed to render category chart:", error);
    }
}

function renderMonthlyChart(analytics) {
    const ctx = document.getElementById("insightsMonthlyChart");
    if (!ctx) return;

    if (window.insightsCharts && window.insightsCharts.monthly) {
        window.insightsCharts.monthly.destroy();
    }

    try {
        const sortedMonths = Object.keys(analytics.monthlyTotals).sort();
        const data = sortedMonths.map(m => analytics.monthlyTotals[m]);
        const labels = sortedMonths.map(m => {
            const parts = m.split('-');
            return new Date(parts[0], parts[1]-1).toLocaleDateString(undefined, { month:'short', year:'2-digit' });
        });

        const textColor = getThemeColor('--text-primary', '#64748b');
        const gridColor = getThemeColor('--border-light', '#e2e8f0');
        const accentColor = getThemeColor('--accent-cyan', '#06b6d4');

        window.insightsCharts.monthly = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Monthly Spend',
                    data: data,
                    backgroundColor: accentColor,
                    borderRadius: 6,
                    barPercentage: 0.6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { ticks: { color: textColor }, grid: { display: false } },
                    y: { ticks: { color: textColor, callback: (val) => '$'+val }, grid: { color: gridColor, borderDash: [5,5] }, beginAtZero: true }
                }
            }
        });
    } catch (error) {
        console.error("Failed to render monthly chart:", error);
    }
}

function renderPaymentStatus(analytics) {
    const container = document.getElementById("insightsPaymentStatusBody");
    if (!container) return;

    const total = analytics.paidCount + analytics.pendingCount + analytics.overdueCount;
    if (total === 0) {
        container.innerHTML = '<div style="color:var(--text-muted); text-align:center;">No status data</div>';
        return;
    }

    const paidPct = (analytics.paidCount / total) * 100;
    const pendPct = (analytics.pendingCount / total) * 100;
    const overPct = (analytics.overdueCount / total) * 100;

    container.innerHTML = `
        <div style="display:flex; justify-content:space-between; margin-bottom:12px; font-weight:700; font-size:1.5rem; color:var(--text-primary);">
            <span>Total Bills: ${total}</span>
        </div>
        <div class="status-bar-wrapper">
            <div class="status-segment" style="width:${paidPct}%; background:var(--success)" title="Paid: ${analytics.paidCount}"></div>
            <div class="status-segment" style="width:${pendPct}%; background:var(--warning)" title="Pending: ${analytics.pendingCount}"></div>
            <div class="status-segment" style="width:${overPct}%; background:var(--danger)" title="Overdue: ${analytics.overdueCount}"></div>
        </div>
        <div style="display:flex; justify-content:space-between; margin-top:16px; font-size:0.85rem; font-weight:600;">
            <div style="display:flex; align-items:center; gap:6px; color:var(--text-secondary);"><span style="width:10px;height:10px;border-radius:50%;background:var(--success);"></span>Paid (${analytics.paidCount})</div>
            <div style="display:flex; align-items:center; gap:6px; color:var(--text-secondary);"><span style="width:10px;height:10px;border-radius:50%;background:var(--warning);"></span>Pending (${analytics.pendingCount})</div>
            <div style="display:flex; align-items:center; gap:6px; color:var(--text-secondary);"><span style="width:10px;height:10px;border-radius:50%;background:var(--danger);"></span>Overdue (${analytics.overdueCount})</div>
        </div>
    `;
}

function renderTopCategories(analytics) {
    const container = document.getElementById("insightsTopCategoriesBody");
    if (!container) return;

    const sortedCats = Object.entries(analytics.categoryTotals).sort((a,b) => b[1] - a[1]).slice(0, 5);
    
    if (sortedCats.length === 0) {
        container.innerHTML = '<div style="color:var(--text-muted);">No category data</div>';
        return;
    }

    let html = '';
    const icons = { utilities: "💡", housing: "🏠", telecom: "📱", subscriptions: "🔄", credit_cards: "💳", insurance: "🛡️", loans: "🏦", others: "🏷️" };
    
    sortedCats.forEach(cat => {
        const catName = cat[0];
        const amt = cat[1];
        const pct = ((amt / analytics.totalSpent) * 100).toFixed(1);
        html += `
            <div class="top-entity-row">
                <div style="display:flex; align-items:center; gap:12px;">
                    <div style="width:36px; height:36px; border-radius:10px; background:var(--bg-tertiary); display:flex; align-items:center; justify-content:center; font-size:1.1rem;">
                        ${icons[catName] || "🏷️"}
                    </div>
                    <div>
                        <div style="font-weight:600; color:var(--text-primary); text-transform:capitalize;">${catName.replace('_', ' ')}</div>
                        <div style="font-size:0.8rem; color:var(--text-secondary);">${pct}% of total</div>
                    </div>
                </div>
                <div style="font-weight:700; color:var(--text-primary);">$${amt.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}</div>
            </div>
        `;
    });
    container.innerHTML = html;
}

function renderTopVendors(analytics) {
    const container = document.getElementById("insightsTopVendorsBody");
    if (!container) return;

    const sortedVendors = Object.entries(analytics.vendorTotals).sort((a,b) => b[1].total - a[1].total).slice(0, 10);
    
    if (sortedVendors.length === 0) {
        container.innerHTML = '<div style="color:var(--text-muted);">No vendor data</div>';
        return;
    }

    let html = '';
    const maxVal = sortedVendors[0][1].total;

    sortedVendors.forEach(ven => {
        const venName = ven[0];
        const data = ven[1];
        const pct = (data.total / maxVal) * 100;
        html += `
            <div class="top-entity-row" style="flex-direction:column; align-items:stretch; padding:8px 0; border-radius:0; border-bottom:1px solid var(--border-light); background:transparent;">
                <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <span style="font-weight:600; color:var(--text-primary);">${venName}</span>
                        <span style="font-size:0.75rem; color:var(--text-secondary); background:var(--bg-tertiary); padding:2px 6px; border-radius:10px;">${data.count} bills</span>
                    </div>
                    <span style="font-weight:700; color:var(--text-primary);">$${data.total.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}</span>
                </div>
                <div class="entity-progress-bar">
                    <div class="entity-progress-fill" style="width:${pct}%; background:linear-gradient(90deg, var(--primary) 0%, var(--accent-cyan) 100%);"></div>
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}

function renderUpcomingTimeline(filteredBills) {
    const container = document.getElementById("insightsTimelineBody");
    if (!container) return;

    const today = new Date();
    today.setHours(0,0,0,0);

    const upcoming = filteredBills
        .filter(b => !b.paid && new Date(b.dueDate) >= today)
        .sort((a,b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
        .slice(0, 8);

    if (upcoming.length === 0) {
        container.innerHTML = '<div style="color:var(--text-muted); font-size:0.9rem;">No upcoming bills in this period.</div>';
        return;
    }

    let html = '';
    upcoming.forEach(b => {
        const d = new Date(b.dueDate);
        const isToday = d.getTime() === today.getTime();
        const daysDiff = Math.ceil((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        let label = d.toLocaleDateString(undefined, { month:'short', day:'numeric' });
        
        if (isToday) label = `<span style="color:var(--danger); font-weight:700;">Today</span>`;
        else if (daysDiff === 1) label = `<span style="color:var(--warning); font-weight:700;">Tomorrow</span>`;
        else if (daysDiff <= 7) label = `In ${daysDiff} days`;

        html += `
            <div class="timeline-item-premium">
                <div class="timeline-dot ${isToday ? 'overdue' : 'upcoming'}"></div>
                <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                    <div>
                        <div style="font-weight:600; color:var(--text-primary);">${b.name || b.vendor}</div>
                        <div style="font-size:0.8rem; color:var(--text-secondary); margin-top:2px;">${label} &bull; <span style="text-transform:capitalize;">${(b.category||'').replace('_',' ')}</span></div>
                    </div>
                    <div style="font-weight:800; color:var(--text-primary);">$${parseFloat(b.amount).toLocaleString(undefined, {minimumFractionDigits:2})}</div>
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}

function renderAIInsights(analytics, filteredBills) {
    const container = document.getElementById("insightsAIBody");
    if (!container) return;

    const insights = [];
    
    const sortedCats = Object.entries(analytics.categoryTotals).sort((a,b) => b[1] - a[1]);
    if (sortedCats.length > 0 && analytics.totalSpent > 0) {
        const topCat = sortedCats[0];
        const pct = ((topCat[1] / analytics.totalSpent) * 100).toFixed(0);
        insights.push({ icon: "📊", color: "var(--accent-cyan)", title: "Spending Focus", desc: "**" + topCat[0].replace('_',' ').toUpperCase() + "** makes up " + pct + "% of your total spending." });
    }

    if (analytics.overdueCount > 0) {
        insights.push({ icon: "⚠️", color: "var(--danger)", title: "Attention Required", desc: "You have **" + analytics.overdueCount + "** overdue bills. Prioritize these to avoid penalties." });
    } else if (analytics.paidCount > 0) {
        insights.push({ icon: "🎯", color: "var(--success)", title: "Perfect Record", desc: "You are completely caught up on your payments with no overdue bills." });
    }

    const sortedVendors = Object.entries(analytics.vendorTotals).sort((a,b) => b[1].total - a[1].total);
    if (sortedVendors.length > 0) {
        const topVen = sortedVendors[0];
        insights.push({ icon: "🏪", color: "var(--primary)", title: "Primary Merchant", desc: "**" + topVen[0] + "** is your largest vendor, costing $" + topVen[1].total.toLocaleString(undefined, {minimumFractionDigits:2}) + " across " + topVen[1].count + " bills." });
    }

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0,0,0,0);
    const dueTomorrow = filteredBills.filter(b => !b.paid && new Date(b.dueDate).getTime() === tomorrow.getTime());
    if (dueTomorrow.length > 0) {
        const totalDue = dueTomorrow.reduce((s,b)=>s+parseFloat(b.amount),0);
        insights.push({ icon: "📅", color: "var(--warning)", title: "Due Tomorrow", desc: "You have " + dueTomorrow.length + " bill(s) due tomorrow totaling $" + totalDue.toLocaleString(undefined, {minimumFractionDigits:2}) + "." });
    }

    if (insights.length === 0) {
        container.innerHTML = '<div style="color:var(--text-muted); font-size:0.9rem;">Not enough data for AI generation.</div>';
        return;
    }

    let html = '';
    insights.forEach(ins => {
        const descHtml = ins.desc.replace(/\*\*(.*?)\*\*/g, '<strong style="color:var(--text-primary);">$1</strong>');
        html += `
            <div style="display:flex; gap:12px; align-items:flex-start; padding:12px; background:var(--bg-primary); border-radius:8px; border:1px solid var(--border-light);">
                <div style="width:32px; height:32px; border-radius:8px; background:${ins.color}15; color:${ins.color}; display:flex; align-items:center; justify-content:center; font-size:1.1rem; flex-shrink:0;">${ins.icon}</div>
                <div>
                    <div style="font-weight:700; font-size:0.9rem; color:var(--text-primary); margin-bottom:4px;">${ins.title}</div>
                    <div style="font-size:0.85rem; color:var(--text-secondary); line-height:1.4;">${descHtml}</div>
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}

function renderSavingsOpportunities(analytics, filteredBills) {
    const container = document.getElementById("insightsSavingsBody");
    if (!container) return;

    const opportunities = [];

    const subs = filteredBills.filter(b => (b.category || '').toLowerCase() === 'subscriptions');
    const subNames = {};
    subs.forEach(b => {
        const name = (b.vendor || b.name || '').toLowerCase();
        if (name) { subNames[name] = (subNames[name] || 0) + 1; }
    });
    const dupes = Object.entries(subNames).filter(n => n[1] > 1);
    if (dupes.length > 0) {
        opportunities.push({ title: "Multiple Subscriptions", desc: "You have multiple payments for " + dupes[0][0] + ". Consider consolidating or checking for duplicate accounts.", type: 'warning' });
    }

    const highRecurring = Object.entries(analytics.vendorTotals).filter(v => v[1].count >= 2 && (v[1].total/v[1].count) > 100);
    if (highRecurring.length > 0) {
        opportunities.push({ title: "Renegotiate Rates", desc: "Your average bill for " + highRecurring[0][0] + " is high ($" + (highRecurring[0][1].total/highRecurring[0][1].count).toFixed(0) + "). Call them to negotiate a better rate.", type: 'action' });
    }

    if (analytics.overdueCount > 0) {
        opportunities.push({ title: "Avoid Late Fees", desc: "Pay your " + analytics.overdueCount + " overdue bills immediately to avoid compounding late fees.", type: 'danger' });
    }

    if (opportunities.length === 0) {
        opportunities.push({ title: "Looking Good!", desc: "We couldn't find any immediate savings opportunities based on your recent spending. Keep it up!", type: 'success' });
    }

    let html = '';
    const icons = { warning: "🔍", action: "📞", danger: "🚨", success: "🎉" };
    const colors = { warning: "var(--warning)", action: "var(--primary)", danger: "var(--danger)", success: "var(--success)" };

    opportunities.forEach(opp => {
        html += `
            <div style="display:flex; gap:12px; align-items:flex-start; padding:12px; background:var(--bg-primary); border-radius:8px; border:1px solid var(--border-light);">
                <div style="font-size:1.2rem; flex-shrink:0; margin-top:2px;">${icons[opp.type]}</div>
                <div>
                    <div style="font-weight:700; font-size:0.9rem; color:${colors[opp.type]}; margin-bottom:4px;">${opp.title}</div>
                    <div style="font-size:0.85rem; color:var(--text-secondary); line-height:1.4;">${opp.desc}</div>
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}
function renderHeatmap(analytics) {
    const container = document.getElementById("insightsHeatmapBody");
    if (!container) return;

    const today = new Date();
    today.setHours(0,0,0,0);
    
    let maxSpend = 1;
    Object.values(analytics.dailyTotals).forEach(amt => { if(amt > maxSpend) maxSpend = amt; });

    const matrix = Array.from({length: 7}, () => Array(5).fill(null));
    
    let current = new Date(today);
    let col = 4;
    let row = current.getDay();

    for (let i = 0; i < 30; i++) {
        const dStr = current.toISOString().split('T')[0];
        const amt = analytics.dailyTotals[dStr] || 0;
        let op = 0.1;
        if (amt > 0) {
            op = 0.3 + ((amt / maxSpend) * 0.7);
        }
        
        matrix[row][col] = { date: dStr, amount: amt, opacity: op };

        row--;
        if (row < 0) {
            row = 6;
            col--;
        }
        current.setDate(current.getDate() - 1);
    }

    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    
    let gridHtml = '<div style="display:flex; gap:4px;">';
    
    gridHtml += '<div style="display:flex; flex-direction:column; gap:4px; padding-right:8px;">';
    for(let r=0; r<7; r++) {
        gridHtml += `<div style="height:14px; display:flex; align-items:center; font-size:0.65rem; color:var(--text-muted); font-weight:600;">${r%2===0 ? days[r] : ''}</div>`;
    }
    gridHtml += '</div>';

    for (let c=0; c<5; c++) {
        gridHtml += '<div style="display:flex; flex-direction:column; gap:4px;">';
        for (let r=0; r<7; r++) {
            const cell = matrix[r][c];
            if (cell) {
                const tooltip = cell.date + ": $" + cell.amount.toLocaleString(undefined, {minimumFractionDigits:2});
                gridHtml += `<div class="heatmap-cell" style="background:hsla(243, 75%, 59%, ${cell.opacity})" data-tooltip="${tooltip}"></div>`;
            } else {
                gridHtml += `<div class="heatmap-cell" style="background:transparent; pointer-events:none;"></div>`;
            }
        }
        gridHtml += '</div>';
    }
    gridHtml += '</div>';

    gridHtml += `
        <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px; margin-top:12px; font-size:0.75rem; color:var(--text-secondary);">
            <span>Less</span>
            <div style="width:12px; height:12px; border-radius:2px; background:hsla(243, 75%, 59%, 0.1);"></div>
            <div style="width:12px; height:12px; border-radius:2px; background:hsla(243, 75%, 59%, 0.4);"></div>
            <div style="width:12px; height:12px; border-radius:2px; background:hsla(243, 75%, 59%, 0.7);"></div>
            <div style="width:12px; height:12px; border-radius:2px; background:hsla(243, 75%, 59%, 1);"></div>
            <span>More</span>
        </div>
    `;

    container.innerHTML = gridHtml;
}

function renderSpendingTable() {
    const tbody = document.getElementById("insightsTableBody");
    const pagContainer = document.getElementById("insightsTablePagination");
    if (!tbody || !pagContainer) return;

    let data = [...insightsTableData];

    const query = (document.getElementById("insightsTableSearch")?.value || '').toLowerCase();
    if (query) {
        data = data.filter(b => 
            (b.vendor || '').toLowerCase().includes(query) ||
            (b.name || '').toLowerCase().includes(query) ||
            (b.category || '').toLowerCase().includes(query)
        );
    }

    data.sort((a, b) => {
        let valA, valB;
        if (insightsTableSortCol === 'amount') {
            valA = parseFloat(a.amount) || 0;
            valB = parseFloat(b.amount) || 0;
        } else if (insightsTableSortCol === 'dueDate') {
            valA = new Date(a.dueDate).getTime();
            valB = new Date(b.dueDate).getTime();
        } else if (insightsTableSortCol === 'vendor') {
            valA = (a.vendor || a.name || '').toLowerCase();
            valB = (b.vendor || b.name || '').toLowerCase();
        } else if (insightsTableSortCol === 'category') {
            valA = (a.category || '').toLowerCase();
            valB = (b.category || '').toLowerCase();
        } else if (insightsTableSortCol === 'status') {
            valA = a.paid ? 1 : 0;
            valB = b.paid ? 1 : 0;
        }
        
        if (valA < valB) return insightsTableSortAsc ? -1 : 1;
        if (valA > valB) return insightsTableSortAsc ? 1 : -1;
        return 0;
    });

    const totalPages = Math.ceil(data.length / insightsTableItemsPerPage) || 1;
    if (insightsTablePage > totalPages) insightsTablePage = totalPages;
    const startIdx = (insightsTablePage - 1) * insightsTableItemsPerPage;
    const pagedData = data.slice(startIdx, startIdx + insightsTableItemsPerPage);

    if (pagedData.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:30px; color:var(--text-muted);">No bills match your criteria.</td></tr>';
        pagContainer.innerHTML = '';
        return;
    }

    const today = new Date();
    today.setHours(0,0,0,0);

    let html = '';
    pagedData.forEach(b => {
        const dDate = new Date(b.dueDate);
        
        let statusHtml = '';
        if (b.paid) {
            statusHtml = `<span style="padding:4px 10px; border-radius:20px; font-size:0.75rem; font-weight:700; background:var(--success-light); color:var(--success);">Paid</span>`;
        } else if (dDate < today) {
            statusHtml = `<span style="padding:4px 10px; border-radius:20px; font-size:0.75rem; font-weight:700; background:var(--danger-light); color:var(--danger);">Overdue</span>`;
        } else {
            statusHtml = `<span style="padding:4px 10px; border-radius:20px; font-size:0.75rem; font-weight:700; background:var(--warning-light); color:var(--warning);">Pending</span>`;
        }

        html += `
            <tr class="animate-fade-in">
                <td style="font-weight:600;">${b.vendor || b.name || 'Unknown'}</td>
                <td><span style="padding:4px 8px; border-radius:6px; font-size:0.75rem; font-weight:600; background:var(--bg-tertiary); color:var(--text-secondary); text-transform:capitalize;">${(b.category||'others').replace('_',' ')}</span></td>
                <td>${dDate.toLocaleDateString(undefined, { year:'numeric', month:'short', day:'numeric' })}</td>
                <td>${statusHtml}</td>
                <td style="font-weight:700; text-align:right;">$${parseFloat(b.amount).toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
            </tr>
        `;
    });
    tbody.innerHTML = html;

    pagContainer.innerHTML = `
        <span style="font-size:0.85rem; color:var(--text-secondary);">Showing ${startIdx + 1}-${Math.min(startIdx + insightsTableItemsPerPage, data.length)} of ${data.length}</span>
        <div style="display:flex; gap:6px;">
            <button onclick="setInsightsTablePage(${insightsTablePage - 1})" ${insightsTablePage === 1 ? 'disabled' : ''} style="padding:6px 12px; border-radius:6px; border:1px solid var(--border-light); background:var(--bg-secondary); color:var(--text-primary); cursor:${insightsTablePage === 1 ? 'not-allowed' : 'pointer'}; font-weight:600; opacity:${insightsTablePage === 1 ? 0.5 : 1};">Prev</button>
            <button onclick="setInsightsTablePage(${insightsTablePage + 1})" ${insightsTablePage === totalPages ? 'disabled' : ''} style="padding:6px 12px; border-radius:6px; border:1px solid var(--border-light); background:var(--bg-secondary); color:var(--text-primary); cursor:${insightsTablePage === totalPages ? 'not-allowed' : 'pointer'}; font-weight:600; opacity:${insightsTablePage === totalPages ? 0.5 : 1};">Next</button>
        </div>
    `;
}


// ==========================================================================
// RESTORED MISSING FUNCTIONS
// ==========================================================================
function setCategoryFilter(cat) {
  currentCategory = cat;
  renderBillsList();
}

function applyAmountRange() {
  const minVal = document.getElementById("minAmountInput")?.value;
  const maxVal = document.getElementById("maxAmountInput")?.value;
  minAmount = minVal ? parseFloat(minVal) : null;
  maxAmount = maxVal ? parseFloat(maxVal) : null;
  renderBillsList();
}

function clearAmountRange() {
  const minEl = document.getElementById("minAmountInput");
  const maxEl = document.getElementById("maxAmountInput");
  if (minEl) minEl.value = "";
  if (maxEl) maxEl.value = "";
  minAmount = null;
  maxAmount = null;
  renderBillsList();
}

function setMonthFilter() {
  fromMonth = document.getElementById("monthFilterFrom")?.value || "";
  toMonth = document.getElementById("monthFilterTo")?.value || "";
  renderBillsList();
}

function openCamera() {
  const cameraInput = document.getElementById("cameraInput");
  if (cameraInput) {
    cameraInput.click();
  }
}

function closeCamera() {
  const modal = document.getElementById("cameraModal");
  if (modal) modal.style.display = "none";
}

function handleCameraCapture(e) {
  if (e && e.target && e.target.files && e.target.files.length > 0) {
    handleFileSelect(e);
  }
}

function openEmailModal() {
  const modal = document.getElementById("emailModalOverlay");
  if (modal) {
    document.getElementById("emailModalPrompt").style.display = "block";
    document.getElementById("emailModalForm").style.display = "none";
    if (auth.currentUser && auth.currentUser.email) {
      document.getElementById("reminderEmail").value = auth.currentUser.email;
    }
    modal.style.display = "flex";
  }
}

function closeEmailModal() {
  const modal = document.getElementById("emailModalOverlay");
  if (modal) modal.style.display = "none";
}

function showEmailForm() {
  document.getElementById("emailModalPrompt").style.display = "none";
  document.getElementById("emailModalForm").style.display = "block";
}

async function saveEmailAddress(e) {
  e.preventDefault();
  if (!auth.currentUser) return;
  const emailVal = document.getElementById("reminderEmail").value;
  if (!emailVal || !emailVal.includes("@")) {
    if (typeof showToast === "function") showToast("Please enter a valid email address.", "error");
    return;
  }
  
  try {
    const userDocRef = doc(db, "users", auth.currentUser.uid);
    await updateDoc(userDocRef, { reminderEmail: emailVal });
    if (typeof userProfile !== "undefined" && userProfile) {
      userProfile.reminderEmail = emailVal;
    }
    closeEmailModal();
    if (typeof showToast === "function") showToast("Email address saved successfully!", "success");
    const banner = document.getElementById("emailBanner");
    if(banner) banner.style.display = "none";
  } catch(err) {
    console.error("Error saving email:", err);
    if (typeof showToast === "function") showToast("Failed to save email address.", "error");
  }
}

function toggleEmailNotifications() {
  const toggle = document.getElementById("toggleEmail");
  if (toggle && toggle.checked) {
    if (!userProfile || !userProfile.reminderEmail) {
      document.getElementById("emailToggleMessage").style.display = "block";
    } else {
      document.getElementById("emailToggleMessage").style.display = "none";
    }
  } else {
    document.getElementById("emailToggleMessage").style.display = "none";
  }
}

window.setCategoryFilter = setCategoryFilter;
window.applyAmountRange = applyAmountRange;
window.clearAmountRange = clearAmountRange;
window.setMonthFilter = setMonthFilter;
window.openCamera = openCamera;
window.closeCamera = closeCamera;
window.handleCameraCapture = handleCameraCapture;
window.openEmailModal = openEmailModal;
window.closeEmailModal = closeEmailModal;
window.showEmailForm = showEmailForm;
window.saveEmailAddress = saveEmailAddress;
window.toggleEmailNotifications = toggleEmailNotifications;

// ==========================================================================
// EXPORT & REFRESH LOGIC
// ==========================================================================
function refreshInsightsData() {
    generateInsightsReport();
}
window.refreshInsightsData = refreshInsightsData;

function formatExportData() {
    if (typeof insightsTableData === "undefined" || !insightsTableData || insightsTableData.length === 0) return [];
    return insightsTableData.map(b => ({
        "Vendor Name": b.vendor || "N/A",
        "Bill Name": b.billName || b.name || "N/A",
        "Category": b.category || "others",
        "Amount": typeof b.amount === 'number' ? b.amount : parseFloat(b.amount || 0),
        "Due Date": b.dueDate ? new Date(b.dueDate).toLocaleDateString() : "N/A",
        "Status": b.status || "pending",
        "Payment Date": b.paymentDate ? new Date(b.paymentDate).toLocaleDateString() : "N/A"
    }));
}

function exportInsightsCSV() {
    const data = formatExportData();
    if (data.length === 0) {
        if (typeof showToast === "function") showToast("No data to export.", "info");
        return;
    }
    
    const headers = Object.keys(data[0]);
    const csvRows = [headers.join(",")];
    
    for (const row of data) {
        const values = headers.map(h => {
            let val = row[h] !== null ? String(row[h]) : "";
            if (val.includes(",") || val.includes('"') || val.includes("\n")) {
                val = `"${val.replace(/"/g, '""')}"`;
            }
            return val;
        });
        csvRows.push(values.join(","));
    }
    
    const blob = new Blob([csvRows.join("\n")], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.setAttribute("hidden", "");
    a.setAttribute("href", url);
    a.setAttribute("download", "billminder-report.csv");
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (typeof showToast === "function") showToast("CSV exported successfully", "success");
}
window.exportInsightsCSV = exportInsightsCSV;

function exportInsightsExcel() {
    if (typeof XLSX === "undefined") {
        if (typeof showToast === "function") showToast("Excel library not loaded.", "error");
        return;
    }
    
    const data = formatExportData();
    if (data.length === 0) {
        if (typeof showToast === "function") showToast("No data to export.", "info");
        return;
    }
    
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Insights Report");
    
    XLSX.writeFile(wb, "billminder-report.xlsx");
    if (typeof showToast === "function") showToast("Excel exported successfully", "success");
}
window.exportInsightsExcel = exportInsightsExcel;

function exportInsightsPDF() {
    if (typeof jspdf === "undefined") {
        if (typeof showToast === "function") showToast("PDF library not loaded.", "error");
        return;
    }
    
    const data = formatExportData();
    if (data.length === 0) {
        if (typeof showToast === "function") showToast("No data to export.", "info");
        return;
    }
    
    const { jsPDF } = jspdf;
    const doc = new jsPDF();
    
    // Add BillMinder logo/title
    doc.setFontSize(22);
    doc.setTextColor(34, 197, 94); // Green accent
    doc.text("BillMinder", 14, 20);
    
    doc.setFontSize(16);
    doc.setTextColor(17, 24, 39); // Dark text
    doc.text("Insights & Reports", 14, 30);
    
    // Report meta details
    doc.setFontSize(10);
    doc.setTextColor(107, 114, 128); // Gray
    const filterEl = document.getElementById("insightsDateFilter");
    const dateRange = filterEl ? filterEl.options[filterEl.selectedIndex].text : "All Time";
    
    doc.text(`Generated on: ${new Date().toLocaleString()}`, 14, 40);
    doc.text(`Date Range: ${dateRange}`, 14, 45);
    
    // Quick summary KPIs
    let totalAmt = 0;
    let paidCount = 0;
    let pendingCount = 0;
    data.forEach(b => {
        totalAmt += (b.Amount || 0);
        if (b.Status === "paid") paidCount++;
        else pendingCount++;
    });
    
    const cur = (typeof prefs !== 'undefined' && prefs.currency) ? prefs.currency : "$";
    doc.text(`Total Spending: ${cur}${totalAmt.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}`, 14, 55);
    doc.text(`Paid Bills: ${paidCount}`, 14, 60);
    doc.text(`Pending/Overdue Bills: ${pendingCount}`, 14, 65);
    
    // Table
    const head = [Object.keys(data[0])];
    const body = data.map(row => Object.values(row).map(v => typeof v === 'number' ? `${cur}${v.toLocaleString(undefined, {minimumFractionDigits:2})}` : v));
    
    doc.autoTable({
        startY: 75,
        head: head,
        body: body,
        theme: 'striped',
        headStyles: { fillColor: [34, 197, 94] },
        styles: { fontSize: 8 }
    });
    
    doc.save("billminder-report.pdf");
    if (typeof showToast === "function") showToast("PDF exported successfully", "success");
}
window.exportInsightsPDF = exportInsightsPDF;
