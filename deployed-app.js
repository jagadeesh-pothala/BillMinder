// ==========================================================================
// BILLMINDER - UNIFIED FINTECH SAAS DASHBOARD CONTROLLER
// Single Source of Truth with Real-time Firestore Sync
// ==========================================================================

import { auth, db } from "./firebase-config.js";
import { signOut } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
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
let bills = [];
let userProfile = {
  fullName: "User",
  email: "",
  createdAt: new Date().toISOString()
};

let prefs = JSON.parse(localStorage.getItem("bm_prefs")) || {
  currency: "₹",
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
// INITIALIZATION & AUTH GATING
// ==========================================================================
document.addEventListener("DOMContentLoaded", () => {
  setupGlobalDOM();
  setupTheme();
});

// Gated Dashboard Router
auth.onAuthStateChanged((user) => {
  console.log("[DIAG] auth.onAuthStateChanged fired. User:", user ? user.uid : 'null');
  
  if (user) {
    console.log("[DIAG] Authenticated User:", user.uid);
    
    // Cleanup previous streams
    if (unsubscribeUser) unsubscribeUser();
    if (unsubscribeBills) unsubscribeBills();
    
    // 1. Subscribe to User Profile
    const userDocRef = doc(db, "users", user.uid);
    unsubscribeUser = onSnapshot(userDocRef, (snap) => {
      console.log("[DIAG] Profile onSnapshot. exists:", snap.exists());
      if (snap.exists()) {
        userProfile = snap.data();
      } else {
        // Create initial Firestore Profile Document if missing
        userProfile = {
          fullName: user.displayName || user.email.split("@")[0],
          email: user.email,
          createdAt: new Date().toISOString()
        };
        setDoc(userDocRef, userProfile).catch(err => console.error("Error setting fallback doc:", err));
      }
      updateUserProfileUI(user);
    }, (err) => {
      console.warn("[DIAG] Firestore user profile snapshot failed, using auth details:", err);
      updateUserProfileUI(user);
    });
    
    // 2. Subscribe to user's Bills Subcollection
    const billsColRef = collection(db, "users", user.uid, "bills");
    const billsQuery = query(billsColRef, orderBy("dueDate", "asc"));
    unsubscribeBills = onSnapshot(billsQuery, (querySnapshot) => {
      bills = [];
      querySnapshot.forEach((docSnap) => {
        bills.push({ id: docSnap.id, ...docSnap.data() });
      });
      console.log("Synced bills count:", bills.length);
      
      // Update UI components dynamically
      updateMetrics();
      renderActiveView();
    }, (err) => {
      console.error("[DIAG] Firestore bills subcollection query failed:", err);
    });
    
  } else {
    console.log("[DIAG] No user session. Redirect reason: user is null in onAuthStateChanged.");
    console.log("REDIRECT REASON: auth.onAuthStateChanged fired with null user. This means the user was signed out.");
    console.log("[DIAG] Redirecting to login.html...");
    window.location.href = "login.html";
  }
});

// ==========================================================================
// THEME & SIDEBAR CACHING
// ==========================================================================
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
  const views = ["dashboard", "bills", "scan", "calendar", "settings", "account"];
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

function updateMetrics() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  let totalDue = 0;
  let totalPaid = 0;
  let totalOverdue = 0;
  let totalBills = bills.length;
  let onTimeCount = 0;
  
  bills.forEach((bill) => {
    const dueDate = new Date(bill.dueDate);
    dueDate.setHours(0, 0, 0, 0);
    const amount = parseFloat(bill.amount) || 0;
    
    if (bill.paid) {
      totalPaid += amount;
      onTimeCount++;
    } else if (dueDate < today) {
      totalOverdue++;
      totalDue += amount;
    } else {
      totalDue += amount;
    }
  });
  
  // Format based on currency pref
  const cur = prefs.currency;
  
  const elDue = document.getElementById("statDue");
  const elPaid = document.getElementById("statPaid");
  const elOverdue = document.getElementById("statOverdue");
  const elTotal = document.getElementById("statTotal");
  const elOnTime = document.getElementById("statOnTimeRate");
  const elAvg = document.getElementById("statAvgBill");
  
  if (elDue) elDue.textContent = `${cur}${totalDue.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  if (elPaid) elPaid.textContent = `${cur}${totalPaid.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  if (elOverdue) elOverdue.textContent = totalOverdue;
  if (elTotal) elTotal.textContent = totalBills;
  if (elOnTime) elOnTime.textContent = totalBills > 0 ? Math.round((onTimeCount / totalBills) * 100) + "%" : "100%";
  if (elAvg) {
    const avg = totalBills > 0 ? (totalDue + totalPaid) / totalBills : 0;
    elAvg.textContent = `${cur}${avg.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  }
  
  // Dynamic top notification bell badge
  const bellBadge = document.getElementById("overdueBadge");
  if (bellBadge) {
    if (totalOverdue > 0 && prefs.showOverdue) {
      bellBadge.textContent = totalOverdue;
      bellBadge.style.display = "block";
    } else {
      bellBadge.style.display = "none";
    }
  }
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
  
  // Hero date info
  const heroSub = document.getElementById("heroSubtitle");
  if (heroSub) {
    const today = new Date();
    const dayName = today.toLocaleDateString("en-IN", { weekday: "long" });
    const dateText = today.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    heroSub.textContent = `${dayName}, ${dateText} • ${bills.length} bills tracked in total.`;
  }
  
  // Auto active highlight in billing modal plan tiers
  const pricingTiers = ["starter", "professional", "business"];
  pricingTiers.forEach((tier) => {
    const el = document.getElementById(`tier-${tier}`);
    if (el) {
      if (plan === tier) {
        el.style.borderColor = "var(--success)";
      } else {
        el.style.borderColor = "var(--border-light)";
      }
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
  if (!user) return;
  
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
  const canvas = document.getElementById("spendingChart");
  if (!canvas) return;
  
  const ctx = canvas.getContext("2d");
  
  // Calculate selected range period
  const selectEl = document.getElementById("chartPeriod");
  const rangeMonths = selectEl ? parseInt(selectEl.value) : 6;
  
  const labels = [];
  const chartData = [];
  const now = new Date();
  
  for (let i = rangeMonths - 1; i >= 0; i--) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
    labels.push(monthDate.toLocaleDateString("en-IN", { month: "short", year: "2-digit" }));
    
    // Sum paid bills for this specific calendar month
    const totalPaid = bills
      .filter((b) => {
        if (!b.paid) return false;
        const bDate = new Date(b.dueDate);
        return bDate.getFullYear() === monthDate.getFullYear() && 
               bDate.getMonth() === monthDate.getMonth();
      })
      .reduce((sum, b) => sum + (parseFloat(b.amount) || 0), 0);
      
    chartData.push(totalPaid);
  }
  
  if (spendingChart) spendingChart.destroy();
  
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const primaryColor = isDark ? "#818cf8" : "#6366f1";
  
  // Create beautiful Area gradient background
  const gradient = ctx.createLinearGradient(0, 0, 0, 260);
  gradient.addColorStop(0, isDark ? "rgba(129, 140, 248, 0.25)" : "rgba(99, 102, 241, 0.2)");
  gradient.addColorStop(1, "rgba(99, 102, 241, 0.0)");
  
  spendingChart = new Chart(ctx, {
    type: "line",
    data: {
      labels: labels,
      datasets: [{
        label: "Settled Bills",
        data: chartData,
        borderColor: primaryColor,
        backgroundColor: gradient,
        borderWidth: 3,
        fill: true,
        tension: 0.35,
        pointBackgroundColor: primaryColor,
        pointBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointBorderWidth: 2,
        pointRadius: 5,
        pointHoverRadius: 8
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: {
            color: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { family: "Inter" },
            callback: function(value) {
              return prefs.currency + value.toLocaleString("en-IN", { maximumFractionDigits: 0 });
            }
          }
        },
        x: {
          grid: { display: false },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { family: "Inter" }
          }
        }
      }
    }
  });
}

// ==========================================================================
// VIEWS - RENDER SUBPAGES
// ==========================================================================

// Dashboard Recent Bills list
function renderDashboardBills() {
  const container = document.getElementById("recentBillsTable");
  if (!container) return;
  
  // Priority: unpaid bills first, sorted by closest due date
  const unpaid = bills.filter(b => !b.paid).sort((a,b) => new Date(a.dueDate) - new Date(b.dueDate));
  const paid = bills.filter(b => b.paid).sort((a,b) => new Date(b.dueDate) - new Date(a.dueDate));
  const recentList = [...unpaid, ...paid].slice(0, 5);
  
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
    html += buildBillTableRowHTML(bill);
  });
  
  html += `</tbody></table>`;
  container.innerHTML = html;
}

// Category progress bars
function renderCategoryBreakdown() {
  const container = document.getElementById("categoryBreakdown");
  if (!container) return;
  
  const categoryLabels = {
    utilities: { name: "Utilities", color: "hsl(45, 100%, 55%)" },
    housing: { name: "Housing", color: "hsl(247, 90%, 65%)" },
    telecom: { name: "Telecom", color: "hsl(187, 85%, 45%)" },
    subscriptions: { name: "Subscriptions", color: "hsl(342, 100%, 65%)" },
    credit_cards: { name: "Credit Cards", color: "hsl(28, 93%, 55%)" },
    insurance: { name: "Insurance", color: "hsl(200, 95%, 45%)" },
    loans: { name: "Loans / EMIs", color: "hsl(120, 60%, 40%)" },
    others: { name: "Others", color: "hsl(215, 16%, 50%)" }
  };
  
  const categoryTotals = {};
  let grandTotal = 0;
  
  bills.forEach((b) => {
    const amt = parseFloat(b.amount) || 0;
    const cat = b.category || "others";
    categoryTotals[cat] = (categoryTotals[cat] || 0) + amt;
    grandTotal += amt;
  });
  
  const activeCategories = Object.keys(categoryTotals).sort((a,b) => categoryTotals[b] - categoryTotals[a]);
  
  if (activeCategories.length === 0 || grandTotal === 0) {
    container.innerHTML = `
      <div class="empty-state-view" style="padding: 1.5rem 0;">
        <p style="font-size: 0.8rem;">No bills summarized yet.</p>
      </div>
    `;
    return;
  }
  
  let html = `<div style="display:flex; flex-direction:column; gap: 0.85rem;">`;
  activeCategories.forEach((cat) => {
    const data = categoryLabels[cat] || categoryLabels.others;
    const amount = categoryTotals[cat];
    const percentage = Math.min(100, Math.round((amount / grandTotal) * 100));
    
    html += `
      <div class="cat-bar">
        <div class="cat-bar-header">
          <span class="cat-bar-label">${data.name}</span>
          <span class="cat-bar-amount">${prefs.currency}${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
        </div>
        <div class="cat-bar-track">
          <div class="cat-bar-fill" style="width: ${percentage}%; background-color: ${data.color};"></div>
        </div>
      </div>
    `;
  });
  html += `</div>`;
  container.innerHTML = html;
}

// Complete Bills view Grid
let currentFilter = "all";
let currentSort = "dueDate";
let searchTerm = "";

function renderBillsList() {
  const container = document.getElementById("billsListContainer");
  if (!container) return;
  
  // Filter logic
  let filtered = bills.filter((b) => {
    const textMatch = b.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                      (b.vendor && b.vendor.toLowerCase().includes(searchTerm.toLowerCase()));
                      
    if (!textMatch) return false;
    
    const today = new Date();
    today.setHours(0,0,0,0);
    const dueDate = new Date(b.dueDate);
    dueDate.setHours(0,0,0,0);
    
    if (currentFilter === "overdue") return !b.paid && dueDate < today;
    if (currentFilter === "upcoming") return !b.paid && dueDate >= today;
    if (currentFilter === "paid") return b.paid;
    
    return true;
  });
  
  // Sorting logic
  filtered.sort((a, b) => {
    if (currentSort === "dueDate") return new Date(a.dueDate) - new Date(b.dueDate);
    if (currentSort === "amount") return (parseFloat(b.amount) || 0) - (parseFloat(a.amount) || 0);
    if (currentSort === "name") return a.name.localeCompare(b.name);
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
  
  if (bill.paid) {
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
  
  return `
    <tr>
      <td>
        <div class="bill-title-cell">
          <div class="bill-cat-avatar ${catClass}">${icon}</div>
          <div>
            <div class="bill-cell-name">${bill.billName || bill.name || "N/A"}</div>
            <div class="bill-cell-vendor">${bill.vendor || "N/A"}</div>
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
            ${bill.paid ? "🔄" : "✅"}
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
      if (userProfile.creditsRemaining !== undefined) updatePayload.creditsRemaining = Math.max(0, credits - 1);
      if (userProfile.remainingCredits !== undefined) updatePayload.remainingCredits = Math.max(0, credits - 1);
      if (userProfile.billCredits !== undefined) updatePayload.billCredits = Math.max(0, credits - 1);
      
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
function handleFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  processFile(file);
}

function handleDrop(e) {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (!file) return;
  processFile(file);
}

function processFile(file) {
  const features = getUserFeatures(userProfile);
  if (!features.scanEnabled) {
    showToast("Your scan credits are exhausted. Please choose a subscription plan.", "error");
    return;
  }
  
  // Check image formats for preview
  if (file.type.startsWith("image/")) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const preview = document.getElementById("filePreview");
      if (preview) {
        preview.innerHTML = `
          <div class="scan-laser-line" id="scanLaserLine"></div>
          <img src="${e.target.result}" alt="OCR Bill Preview">
        `;
        preview.style.display = "block";
      }
    };
    reader.readAsDataURL(file);
  }
  
  // Progress Bar hooks
  const ocrBar = document.getElementById("ocrProgress");
  const ocrFill = document.getElementById("progressFill");
  const ocrLabel = document.getElementById("ocrStatusText");
  
  if (ocrBar) ocrBar.style.display = "block";
  if (ocrFill) ocrFill.style.width = "10%";
  if (ocrLabel) ocrLabel.textContent = "Loading Tesseract AI engine...";
  
  // Toggle scanning laser line
  setTimeout(() => {
    const laser = document.getElementById("scanLaserLine");
    if (laser) laser.style.display = "block";
  }, 100);
  
  if (!file.type.startsWith("image/")) {
    // Non-image parsing simulation
    if (ocrLabel) ocrLabel.textContent = "Extracting text structure... (Simulation)";
    setTimeout(() => {
      simulateExtraction(file.name);
      if (ocrBar) ocrBar.style.display = "none";
      const laser = document.getElementById("scanLaserLine");
      if (laser) laser.style.display = "none";
    }, 1500);
    return;
  }
  
  const readerBase64 = new FileReader();
  readerBase64.onload = async (e) => {
    const base64Data = e.target.result.split(',')[1];
    
    try {
      if (ocrLabel) ocrLabel.textContent = "Extracting via Gemini Flash AI...";
      if (ocrFill) ocrFill.style.width = "50%";
      
      const GEMINI_API_KEY = process.env.GEMINI_API_KEY;// Replace with actual API key
      
      const promptText = `
        Extract bill details from this image.
        Return strictly JSON with these keys:
        - "vendor": Full merchant/vendor name. Do not truncate.
        - "billName": A short descriptive name for the bill.
        - "amount": Extract the exact payable amount without currency symbols (e.g., 1850.00). Handle formats like ₹1,850 or Rs. 1850.
        - "dueDate": Extract the actual due date in YYYY-MM-DD format.
        - "category": Categorize as one of: utilities, housing, telecom, subscriptions, credit_cards, insurance, loans, others. Detect 'electricity', 'water', 'power' as 'utilities'.
      `;

      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: promptText },
              { inline_data: { mime_type: file.type, data: base64Data } }
            ]
          }],
          generationConfig: { response_mime_type: "application/json" }
        })
      });

      const result = await response.json();
      console.log("Raw Gemini response:", result);

      if (!response.ok) throw new Error(result.error?.message || "Gemini API error");

      const extractedText = result.candidates[0].content.parts[0].text;
      const parsedData = JSON.parse(extractedText);
      
      console.log("Parsed JSON:", parsedData);
      console.log("Final extracted values:", parsedData);

      if (ocrFill) ocrFill.style.width = "100%";
      if (ocrLabel) ocrLabel.textContent = "Gemini AI extraction successful!";

      // Populate UI Fields
      const fVendor = document.getElementById("f-vendor");
      const fName = document.getElementById("f-name");
      const fAmount = document.getElementById("f-amount");
      const fDueDate = document.getElementById("f-dueDate");
      const fCategory = document.getElementById("f-category");

      if (fVendor && parsedData.vendor) fVendor.value = parsedData.vendor;
      if (fName && parsedData.billName) fName.value = parsedData.billName;
      if (fAmount && parsedData.amount) {
         fAmount.value = parsedData.amount.toString().replace(/[^\d.]/g, ''); 
      }
      if (fDueDate && parsedData.dueDate) fDueDate.value = parsedData.dueDate;
      if (fCategory && parsedData.category) fCategory.value = parsedData.category.toLowerCase();

      setTimeout(() => {
        if (ocrBar) ocrBar.style.display = "none";
        const laser = document.getElementById("scanLaserLine");
        if (laser) laser.style.display = "none";
      }, 2000);

    } catch (err) {
      console.error("Gemini OCR failed:", err);
      console.log("OCR fallback activation: Falling back to Tesseract.");
      if (ocrLabel) ocrLabel.textContent = "Gemini failed. Falling back to Tesseract OCR...";
      
      // Fallback to Tesseract
      Tesseract.recognize(
        file,
        "eng",
        { logger: (m) => {
            if (m.status === "recognizing text") {
              const progressPercent = Math.max(10, Math.round(m.progress * 100));
              if (ocrFill) ocrFill.style.width = `${progressPercent}%`;
              if (ocrLabel) ocrLabel.textContent = "Scanning text contents via Tesseract AI...";
            }
          }
        }
      ).then(({ data: { text } }) => {
        if (ocrFill) ocrFill.style.width = "100%";
        if (ocrLabel) ocrLabel.textContent = "Tesseract extraction successful!";
        
        extractDataFromText(text, file.name);
        
        setTimeout(() => {
          if (ocrBar) ocrBar.style.display = "none";
          const laser = document.getElementById("scanLaserLine");
          if (laser) laser.style.display = "none";
        }, 2000);
      }).catch((tessErr) => {
        console.error("Tesseract recognition error:", tessErr);
        if (ocrLabel) ocrLabel.textContent = "OCR failed. Falling back to simulation...";
        simulateExtraction(file.name);
        setTimeout(() => {
          if (ocrBar) ocrBar.style.display = "none";
          const laser = document.getElementById("scanLaserLine");
          if (laser) laser.style.display = "none";
        }, 2000);
      });
    }
  };
  readerBase64.readAsDataURL(file);
}

function extractDataFromText(text, filename) {
  let vendor = "Scanned Merchant";
  let amount = "0.00";
  let category = "others";
  let name = "Scanned Bill";
  
  const lines = text.split("\n").map(l => l.trim()).filter(l => l.length > 0);
  if (lines.length > 0) {
    // Guess vendor from top header line
    vendor = lines[0].substring(0, 25);
  }
  
  // Match amount values (largest decimals)
  const amountRegex = /(?:total|amount|due|balance|pay)[\s:]*?\$?([\d,]+\.\d{2})/i;
  const match = text.match(amountRegex);
  if (match && match[1]) {
    amount = match[1].replace(",", "");
  } else {
    const allAmounts = [...text.matchAll(/\$?([\d,]+\.\d{2})/g)].map(m => parseFloat(m[1].replace(",", "")));
    if (allAmounts.length > 0) {
      amount = Math.max(...allAmounts).toFixed(2);
    }
  }
  
  // Guess category keywords
  const lowerText = text.toLowerCase();
  if (lowerText.includes("electr") || lowerText.includes("power") || lowerText.includes("water") || lowerText.includes("gas")) {
    category = "utilities";
    name = "Utility Bill";
  } else if (lowerText.includes("rent") || lowerText.includes("apart") || lowerText.includes("housing")) {
    category = "housing";
    name = "Rent Invoice";
  } else if (lowerText.includes("phone") || lowerText.includes("internet") || lowerText.includes("wireless") || lowerText.includes("telecom")) {
    category = "telecom";
    name = "Telecom Bill";
  } else if (lowerText.includes("netflix") || lowerText.includes("spotify") || lowerText.includes("youtube") || lowerText.includes("subscr")) {
    category = "subscriptions";
    name = "Subscription Renewal";
  }
  
  document.getElementById("f-name").value = name;
  document.getElementById("f-vendor").value = vendor;
  document.getElementById("f-amount").value = amount;
  document.getElementById("f-category").value = category;
  
  // Future buffer date (15 days)
  const date = new Date();
  date.setDate(date.getDate() + 15);
  document.getElementById("f-dueDate").value = date.toISOString().split("T")[0];
  
  showToast("OCR bill details extracted successfully!", "success");
}

function simulateExtraction(filename) {
  const fn = filename.toLowerCase();
  let data = { vendor: "Cloud Services Inc.", amount: "1450.00", cat: "others", name: "Generic Scanned Invoice" };
  
  if (fn.includes("elect") || fn.includes("power") || fn.includes("energy")) {
    data = { vendor: "Electricity Grid Corp", amount: "2200.00", cat: "utilities", name: "Electricity Bill" };
  } else if (fn.includes("water") || fn.includes("municipal")) {
    data = { vendor: "Municipal Water Board", amount: "480.00", cat: "utilities", name: "Water Invoice" };
  } else if (fn.includes("tele") || fn.includes("wifi") || fn.includes("phone") || fn.includes("broadband")) {
    data = { vendor: "Airtel Broadband", amount: "899.00", cat: "telecom", name: "Internet Bill" };
  } else if (fn.includes("netflix") || fn.includes("prime") || fn.includes("spotify")) {
    data = { vendor: "Streaming Services", amount: "199.00", cat: "subscriptions", name: "Subscription renewal" };
  }
  
  document.getElementById("f-name").value = data.name;
  document.getElementById("f-vendor").value = data.vendor;
  document.getElementById("f-amount").value = data.amount;
  document.getElementById("f-category").value = data.cat;
  
  const date = new Date();
  date.setDate(date.getDate() + 15);
  document.getElementById("f-dueDate").value = date.toISOString().split("T")[0];
  
  showToast("OCR simulation details extracted!", "success");
}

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
    window.location.href = "login.html";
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
