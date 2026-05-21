// ==========================================================================
// LawnFin Client Application Engine
// ==========================================================================

// Application State
const state = {
  users: [],
  currentUser: null,
  activeTab: 'dashboard',
  policies: [],
  experts: [],
  bookings: [],
  activeBookingId: null,
  chatInterval: null
};

// Global Headers Helper
function getHeaders() {
  const storedUserId = localStorage.getItem('lawnfin_userId') || '';
  return {
    'Content-Type': 'application/json',
    'x-user-id': storedUserId
  };
}

// App Initialization
document.addEventListener('DOMContentLoaded', async () => {
  initLiveDate();
  
  // 1. Fetch Supabase configuration and initialize the Client SDK
  try {
    const configRes = await fetch('/api/config');
    if (!configRes.ok) throw new Error("Could not load backend configuration.");
    const config = await configRes.json();
    if (config.supabaseUrl && config.supabaseKey) {
      window.supabaseClient = supabase.createClient(config.supabaseUrl, config.supabaseKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true
        }
      });
    }
  } catch (err) {
    console.error("Supabase client failed to initialize:", err);
  }

  // 2. Synchronize active OAuth/redirect sessions from Supabase with the backend public users database
  if (window.supabaseClient) {
    try {
      const { data: { session } } = await window.supabaseClient.auth.getSession();
      if (session) {
        const storedUserId = localStorage.getItem('lawnfin_userId');
        if (!storedUserId) {
          const syncRes = await fetch('/api/auth/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ access_token: session.access_token })
          });
          const syncData = await syncRes.json();
          if (syncRes.ok && syncData.id) {
            localStorage.setItem('lawnfin_userId', syncData.id);
            window.location.reload();
            return;
          }
        }
      }
    } catch (err) {
      console.error("OAuth session synchronization failed:", err);
    }
  }
  
  const userId = localStorage.getItem('lawnfin_userId');
  if (!userId) {
    showAuthOverlay();
    return;
  }
  
  hideAuthOverlay();
  initNavigation();
  initLogout();
  initClaimsWizard();
  initPolicyAnalyzer();
  initFormsAndCalculators();
  
  // Initial page load
  await loadAppState();
  renderCurrentView();
});

// Show / Hide Auth Screen Overlay
function showAuthOverlay() {
  document.getElementById('auth-screen-container').classList.remove('hidden');
  document.querySelector('.app-container').style.filter = 'blur(10px)';
  document.querySelector('.app-container').style.pointerEvents = 'none';
  initAuthFlow();
}

function hideAuthOverlay() {
  document.getElementById('auth-screen-container').classList.add('hidden');
  document.querySelector('.app-container').style.filter = 'none';
  document.querySelector('.app-container').style.pointerEvents = 'auto';
}

// Auth Panel Interactivity & Form Posting
function initAuthFlow() {
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const formLogin = document.getElementById('form-login');
  const formSignup = document.getElementById('form-signup');
  const authAlert = document.getElementById('auth-alert');
  
  const roleRadios = document.querySelectorAll('input[name="signup-role"]');
  const profFields = document.getElementById('auth-professional-fields');
  
  // Tab toggling
  tabLogin.addEventListener('click', () => {
    tabLogin.classList.add('active');
    tabSignup.classList.remove('active');
    formLogin.classList.add('active');
    formSignup.classList.remove('active');
    authAlert.classList.add('hidden');
  });

  tabSignup.addEventListener('click', () => {
    tabSignup.classList.add('active');
    tabLogin.classList.remove('active');
    formSignup.classList.add('active');
    formLogin.classList.remove('active');
    authAlert.classList.add('hidden');
  });

  // Dynamic professional field display
  roleRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
      const selectedRole = e.target.value;
      if (selectedRole === 'lawyer' || selectedRole === 'ca') {
        profFields.classList.remove('collapsed');
        document.getElementById('signup-title').setAttribute('required', 'true');
        document.getElementById('signup-specialization').setAttribute('required', 'true');
        document.getElementById('signup-experience').setAttribute('required', 'true');
        document.getElementById('signup-fee').setAttribute('required', 'true');
      } else {
        profFields.classList.add('collapsed');
        document.getElementById('signup-title').removeAttribute('required');
        document.getElementById('signup-specialization').removeAttribute('required');
        document.getElementById('signup-experience').removeAttribute('required');
        document.getElementById('signup-fee').removeAttribute('required');
      }
    });
  });

  // Login handler
  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    authAlert.classList.add('hidden');
    
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;

    try {
      if (window.supabaseClient) {
        // Authenticate directly with Supabase Auth
        const { data: authData, error: authErr } = await window.supabaseClient.auth.signInWithPassword({
          email,
          password
        });
        if (authErr) throw authErr;
        if (!authData.session) throw new Error("Awaiting verification. Please confirm your email.");

        // Synchronize with backend public users table to get the local integer user ID
        const syncRes = await fetch('/api/auth/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ access_token: authData.session.access_token })
        });
        const syncData = await syncRes.json();
        if (!syncRes.ok) throw new Error(syncData.error || "Session synchronization failed.");

        localStorage.setItem('lawnfin_userId', syncData.id);
        window.location.reload();
      } else {
        // Fallback to direct backend verification (e.g. for PORT 3001 automated integration tests)
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Invalid credentials.');
        }
        
        localStorage.setItem('lawnfin_userId', data.id);
        window.location.reload();
      }
    } catch (err) {
      authAlert.textContent = '❌ ' + err.message;
      authAlert.className = 'auth-alert error';
      authAlert.classList.remove('hidden');
    }
  });

  // Signup handler
  formSignup.addEventListener('submit', async (e) => {
    e.preventDefault();
    authAlert.classList.add('hidden');

    const name = document.getElementById('signup-name').value;
    const email = document.getElementById('signup-email').value;
    const password = document.getElementById('signup-password').value;
    const role = document.querySelector('input[name="signup-role"]:checked').value;
    
    const payload = { name, email, password, role };

    if (role === 'lawyer' || role === 'ca') {
      payload.title = document.getElementById('signup-title').value;
      payload.specialization = document.getElementById('signup-specialization').value;
      payload.experience_years = parseInt(document.getElementById('signup-experience').value, 10);
      payload.hourly_rate = parseFloat(document.getElementById('signup-fee').value);
      payload.bio = document.getElementById('signup-bio').value;
    }

    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Signup failed.');
      }
      
      if (data.verificationPending) {
        authAlert.textContent = '✅ ' + data.message;
        authAlert.className = 'auth-alert success';
        authAlert.classList.remove('hidden');
        formSignup.reset();
      } else {
        localStorage.setItem('lawnfin_userId', data.id);
        authAlert.textContent = '✅ Account created successfully! Logging you in...';
        authAlert.className = 'auth-alert success';
        authAlert.classList.remove('hidden');
        
        setTimeout(() => {
          window.location.reload();
        }, 1200);
      }
    } catch (err) {
      authAlert.textContent = '❌ ' + err.message;
      authAlert.className = 'auth-alert error';
      authAlert.classList.remove('hidden');
    }
  });

  // Social OAuth click handlers
  const googleBtn = document.getElementById('btn-oauth-google');
  const appleBtn = document.getElementById('btn-oauth-apple');
  const microsoftBtn = document.getElementById('btn-oauth-microsoft');

  if (googleBtn) {
    googleBtn.addEventListener('click', async () => {
      if (!window.supabaseClient) {
        authAlert.textContent = "❌ Supabase configuration is missing.";
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
        return;
      }
      const { error } = await window.supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin }
      });
      if (error) {
        authAlert.textContent = "❌ " + error.message;
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
      }
    });
  }

  if (appleBtn) {
    appleBtn.addEventListener('click', async () => {
      if (!window.supabaseClient) {
        authAlert.textContent = "❌ Supabase configuration is missing.";
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
        return;
      }
      const { error } = await window.supabaseClient.auth.signInWithOAuth({
        provider: 'apple',
        options: { redirectTo: window.location.origin }
      });
      if (error) {
        authAlert.textContent = "❌ " + error.message;
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
      }
    });
  }

  if (microsoftBtn) {
    microsoftBtn.addEventListener('click', async () => {
      if (!window.supabaseClient) {
        authAlert.textContent = "❌ Supabase configuration is missing.";
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
        return;
      }
      const { error } = await window.supabaseClient.auth.signInWithOAuth({
        provider: 'azure',
        options: { redirectTo: window.location.origin }
      });
      if (error) {
        authAlert.textContent = "❌ " + error.message;
        authAlert.className = "auth-alert error";
        authAlert.classList.remove('hidden');
      }
    });
  }
}

// Log out action
function initLogout() {
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      localStorage.removeItem('lawnfin_userId');
      state.activeBookingId = null;
      if (state.chatInterval) {
        clearInterval(state.chatInterval);
        state.chatInterval = null;
      }
      if (window.supabaseClient) {
        await window.supabaseClient.auth.signOut();
      }
      window.location.reload();
    });
  }
}

// Live Date in Header
function initLiveDate() {
  const liveDateEl = document.getElementById('live-date');
  if (liveDateEl) {
    const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
    liveDateEl.textContent = new Date().toLocaleDateString('en-US', options);
  }
}

// Sidebar Navigation Router
function initNavigation() {
  const navLinks = document.querySelectorAll('.sidebar-nav .nav-link');
  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      const target = e.currentTarget.getAttribute('data-target');
      
      // Update UI active states
      navLinks.forEach(l => l.classList.remove('active'));
      e.currentTarget.classList.add('active');

      // Update state and render
      state.activeTab = target;
      renderCurrentView();
    });
  });
}

// Load data from Backend APIs based on selected role
async function loadAppState() {
  try {
    // 1. Current Active User profile
    const userRes = await fetch('/api/auth/current', { headers: getHeaders() });
    if (!userRes.ok) {
      localStorage.removeItem('lawnfin_userId');
      window.location.reload();
      return;
    }
    state.currentUser = await userRes.json();

    // Sync Header Text
    document.getElementById('profile-name').textContent = state.currentUser.name;
    document.getElementById('profile-role').textContent = state.currentUser.role.charAt(0).toUpperCase() + state.currentUser.role.slice(1);
    document.getElementById('dashboard-welcome').textContent = `Welcome back, ${state.currentUser.name.split(' ')[0]}!`;

    // Adjust navigation or dashboard fields for professional accounts
    const badgeEl = document.querySelector('.user-role-badge');
    if (state.currentUser.role !== 'client') {
      badgeEl.textContent = `${state.currentUser.role} Dashboard`;
      // Auto-hide elements not relevant to professional, e.g. Policy tracker link
      document.querySelector('button[data-target="policies"]').style.display = 'none';
      if (state.activeTab === 'policies') {
        state.activeTab = 'dashboard';
        document.querySelectorAll('.sidebar-nav .nav-link').forEach(l => {
          l.classList.remove('active');
          if (l.getAttribute('data-target') === 'dashboard') l.classList.add('active');
        });
      }
    } else {
      badgeEl.textContent = 'Demo Client';
      document.querySelector('button[data-target="policies"]').style.display = 'flex';
    }

    // 2. Fetch Policies (if client)
    if (state.currentUser.role === 'client') {
      const policyRes = await fetch('/api/policies', { headers: getHeaders() });
      state.policies = await policyRes.json();
    } else {
      state.policies = [];
    }

    // 3. Fetch bookings
    const bookingRes = await fetch('/api/bookings', { headers: getHeaders() });
    state.bookings = await bookingRes.json();

    // 4. Fetch professional directory list
    const profRes = await fetch('/api/professionals', { headers: getHeaders() });
    state.experts = await profRes.json();

  } catch (err) {
    console.error('Error loading core app state:', err);
  }
}

// Render dynamic content for active SPA panel
function renderCurrentView() {
  // Hide all sections
  document.querySelectorAll('.page-view').forEach(view => {
    view.classList.remove('active');
  });

  // Load and show specific tab
  if (state.activeTab === 'dashboard') {
    renderDashboard();
    document.getElementById('page-dashboard').classList.add('active');
  } else if (state.activeTab === 'policies') {
    renderPolicies();
    document.getElementById('page-policies').classList.add('active');
  } else if (state.activeTab === 'professionals') {
    renderProfessionals();
    document.getElementById('page-professionals').classList.add('active');
  } else if (state.activeTab === 'legal-info') {
    // Reset tabs
    document.getElementById('page-legal-info').classList.add('active');
  }
}


/* ==========================================================================
   1. DASHBOARD COMPONENT RENDER
   ========================================================================== */

function renderDashboard() {
  // Update Counts
  document.getElementById('stat-policies-count').textContent = state.policies.length;
  
  // Calculate Premium sum
  const annualPremium = state.policies.reduce((sum, policy) => sum + policy.premium, 0);
  document.getElementById('stat-premium-outflow').textContent = `₹${annualPremium.toLocaleString('en-IN')}`;

  document.getElementById('stat-bookings-count').textContent = state.bookings.length;

  // Render Bookings List
  const bookingsContainer = document.getElementById('dashboard-bookings-list');
  bookingsContainer.innerHTML = '';

  if (state.bookings.length === 0) {
    bookingsContainer.innerHTML = '<p class="no-data-msg">No upcoming consultations. Go to "Expert Connect" to book a CA or Lawyer.</p>';
    return;
  }

  state.bookings.slice(0, 3).forEach(booking => {
    const card = document.createElement('div');
    card.className = 'dash-booking-card';
    
    const formattedDate = new Date(booking.date).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
    
    // Customize text depending on active role
    const isClient = state.currentUser.role === 'client';
    const partnerName = isClient ? booking.professional_name : booking.client_name;
    const partnerRole = isClient ? (booking.type === 'ca' ? 'Chartered Accountant' : 'Advocate') : 'Client';

    card.innerHTML = `
      <div class="dash-booking-header">
        <div>
          <span class="dash-booking-name">${partnerName}</span>
          <div class="dash-booking-role">${partnerRole}</div>
        </div>
        <span class="user-role-badge" style="background-color: ${booking.status === 'confirmed' ? 'var(--status-success-bg)' : 'var(--status-warning-bg)'}; color: ${booking.status === 'confirmed' ? 'var(--status-success)' : 'var(--status-warning)'}; border:none;">
          ${booking.status}
        </span>
      </div>
      <div class="dash-booking-time">
        <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        <span>${formattedDate} at ${booking.time_slot}</span>
      </div>
      <p class="dash-booking-desc">${booking.description}</p>
      <button class="dash-booking-action" onclick="jumpToConsultation('${booking.id}')">Open Chat Room</button>
    `;
    bookingsContainer.appendChild(card);
  });
}

// Quick navigation router jump helper
window.jumpToConsultation = function(bookingId) {
  state.activeBookingId = parseInt(bookingId);
  // Switch Sidebar tab active state
  document.querySelectorAll('.sidebar-nav .nav-link').forEach(link => {
    link.classList.remove('active');
    if (link.getAttribute('data-target') === 'professionals') {
      link.classList.add('active');
    }
  });

  state.activeTab = 'professionals';
  renderCurrentView();

  // Switch Sub-tabs inside Expert page to Consultations
  document.querySelectorAll('.expert-nav-tabs .tab-btn').forEach(btn => {
    btn.classList.remove('active');
    if (btn.getAttribute('data-type') === 'bookings') {
      btn.classList.add('active');
    }
  });
  
  document.getElementById('expert-directory-pane').classList.remove('active');
  document.getElementById('expert-consultations-pane').classList.add('active');

  // Trigger loading and selection of this specific booking
  loadConsultationChat(bookingId);
};


/* ==========================================================================
   2. POLICIES COMPONENT (CRUD & CLAIM WIZARD)
   ========================================================================== */

function renderPolicies() {
  const cardsGrid = document.getElementById('policy-cards-grid');
  cardsGrid.innerHTML = '';

  if (state.policies.length === 0) {
    cardsGrid.innerHTML = '<p class="no-data-msg">No policies tracked yet. Click "Track New Policy" to add one.</p>';
    return;
  }

  // Populate Claim Select options while rendering
  const claimSelect = document.getElementById('claim-policy-select');
  claimSelect.innerHTML = '<option value="">-- Choose active policy --</option>';

  state.policies.forEach(policy => {
    // 1. Render Card
    const card = document.createElement('div');
    card.className = `glass-card policy-card ${policy.policy_type}`;
    
    const formattedAmount = Number(policy.coverage_amount).toLocaleString('en-IN');
    const formattedPremium = Number(policy.premium).toLocaleString('en-IN');
    
    // Check Expiry State
    const today = new Date();
    const expiry = new Date(policy.expiry_date);
    const diffTime = expiry - today;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    
    let expiryClass = '';
    let expiryText = expiry.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
    if (diffDays < 0) {
      expiryClass = 'expired';
      expiryText = `Expired (${expiryText})`;
    } else if (diffDays <= 90) {
      expiryClass = 'warning';
      expiryText = `Renewal Due (${diffDays} days)`;
    }

    card.innerHTML = `
      <div class="policy-card-header">
        <span class="policy-provider">${policy.provider}</span>
        <div class="policy-actions">
          <button class="policy-action-btn edit" onclick="editPolicyDialog('${policy.id}')" title="Edit Clauses">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button class="policy-action-btn delete" onclick="deletePolicy('${policy.id}')" title="Delete Tracker">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
          </button>
        </div>
      </div>
      <h4 class="policy-name-title">${policy.policy_name}</h4>
      <div class="policy-meta-grid">
        <div class="policy-meta-box">
          <span class="policy-meta-lbl">Sum Insured</span>
          <span class="policy-meta-val">₹${formattedAmount}</span>
        </div>
        <div class="policy-meta-box">
          <span class="policy-meta-lbl">Annual Premium</span>
          <span class="policy-meta-val">₹${formattedPremium}</span>
        </div>
      </div>
      <div class="policy-expiry-row">
        <span class="policy-exp-lbl">Expiry Date:</span>
        <span class="policy-exp-date ${expiryClass}">${expiryText}</span>
      </div>
    `;
    cardsGrid.appendChild(card);

    // 2. Add to Claim list options
    const opt = document.createElement('option');
    opt.value = policy.id;
    opt.textContent = `${policy.policy_name} (Cover: ₹${formattedAmount})`;
    claimSelect.appendChild(opt);
  });
}

// Native Dialog triggers
window.editPolicyDialog = function(id) {
  const policy = state.policies.find(p => p.id === parseInt(id));
  if (!policy) return;

  // Set values to form fields
  document.getElementById('policy-edit-id').value = policy.id;
  document.getElementById('dialog-policy-title').textContent = 'Edit Policy Clauses & Terms';
  document.getElementById('policy-name').value = policy.policy_name;
  document.getElementById('policy-provider').value = policy.provider;
  document.getElementById('policy-type').value = policy.policy_type;
  document.getElementById('policy-coverage').value = policy.coverage_amount;
  document.getElementById('policy-premium').value = policy.premium;
  document.getElementById('policy-expiry').value = policy.expiry_date;
  document.getElementById('policy-copay').value = policy.co_pay === 'N/A' ? '' : policy.co_pay;
  document.getElementById('policy-waiting').value = policy.waiting_period === 'N/A' ? '' : policy.waiting_period;
  document.getElementById('policy-deductible').value = policy.deductibles === 'N/A' ? '' : policy.deductibles;
  document.getElementById('policy-exclusions').value = policy.exclusions === 'N/A' ? '' : policy.exclusions;

  const dialog = document.getElementById('dialog-policy');
  dialog.showModal();
};

window.deletePolicy = async function(id) {
  if (!confirm("Are you sure you want to stop tracking this policy? This action deletes local metrics.")) return;
  try {
    const res = await fetch(`/api/policies/${id}`, {
      method: 'DELETE',
      headers: getHeaders()
    });
    if (res.ok) {
      await loadAppState();
      renderPolicies();
      renderDashboard();
    } else {
      const data = await res.json();
      alert("Error deleting policy: " + data.error);
    }
  } catch (err) {
    console.error(err);
  }
};

// Wizard Steps handlers
// Wizard Steps handlers
function initClaimsWizard() {
  const selectPolicy = document.getElementById('claim-policy-select');
  const btnNext1 = document.getElementById('btn-claim-wizard-next1');
  const btnBack2 = document.getElementById('btn-claim-wizard-back2');
  const btnAnalyze = document.getElementById('btn-claim-wizard-analyze');
  const btnReset = document.getElementById('btn-claim-wizard-reset');

  const step1 = document.getElementById('claim-wizard-step1');
  const step2 = document.getElementById('claim-wizard-step2');
  const step3 = document.getElementById('claim-wizard-step3');

  const hoursInput = document.getElementById('num-health-hours');
  const hoursWarning = document.getElementById('health-hours-warning');
  const hoursNormal = document.getElementById('health-hours-normal');

  // Helper to sync segmented buttons UI from checkboxes
  function syncSegmentedButtonsFromCheckboxes() {
    document.querySelectorAll('.segmented-control').forEach(control => {
      const syncId = control.getAttribute('data-sync');
      const checkbox = document.getElementById(syncId);
      if (checkbox) {
        control.querySelectorAll('.segmented-btn').forEach(btn => {
          const val = btn.getAttribute('data-val') === 'true';
          if (checkbox.checked === val) {
            btn.classList.add('active');
          } else {
            btn.classList.remove('active');
          }
        });
      }
    });
  }

  // Initialize segmented button click handlers
  document.querySelectorAll('.segmented-control .segmented-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const currentBtn = e.currentTarget;
      const control = currentBtn.closest('.segmented-control');
      const syncId = control.getAttribute('data-sync');
      const val = currentBtn.getAttribute('data-val') === 'true';

      // Toggle active classes in UI
      control.querySelectorAll('.segmented-btn').forEach(b => b.classList.remove('active'));
      currentBtn.classList.add('active');

      // Set the hidden checkbox state
      const checkbox = document.getElementById(syncId);
      if (checkbox) {
        checkbox.checked = val;
        // Dispatch change event so dynamic logic triggers
        checkbox.dispatchEvent(new Event('change'));
      }
    });
  });

  // Hours notified input handler
  if (hoursInput) {
    const checkHours = () => {
      const hours = parseInt(hoursInput.value) || 0;
      if (hours > 24) {
        hoursWarning.style.display = 'block';
        hoursNormal.style.display = 'none';
      } else {
        hoursWarning.style.display = 'none';
        hoursNormal.style.display = 'block';
      }
    };
    hoursInput.addEventListener('input', checkHours);
    hoursInput.addEventListener('change', checkHours);
  }

  // Setup dynamic waiting period sub-check and change listener immediately
  const pedChk = document.getElementById('chk-health-ped');
  const waitingGroup = document.getElementById('ped-passed-group');
  if (pedChk && waitingGroup) {
    pedChk.addEventListener('change', (e) => {
      waitingGroup.style.display = e.target.checked ? 'block' : 'none';
    });
  }

  // Trigger diagnostics options based on chosen type
  btnNext1.addEventListener('click', () => {
    const policyId = selectPolicy.value;
    if (!policyId) {
      alert("Please select an active policy from your database tracker.");
      return;
    }

    const policy = state.policies.find(p => p.id === parseInt(policyId));
    if (!policy) return;

    // Show correct sub-forms
    document.getElementById('claim-selected-policy-type').textContent = `${policy.policy_name} Diagnostics (${policy.policy_type.toUpperCase()})`;
    
    // Hide all diagnostic sets
    document.querySelectorAll('.diagnostic-questions-subform').forEach(form => form.style.display = 'none');
    
    if (policy.policy_type === 'health') {
      document.getElementById('diag-health-questions').style.display = 'flex';
      // Sync waiting period display on navigation
      if (pedChk && waitingGroup) {
        waitingGroup.style.display = pedChk.checked ? 'block' : 'none';
      }
    } else if (policy.policy_type === 'motor') {
      document.getElementById('diag-motor-questions').style.display = 'flex';
    } else if (policy.policy_type === 'electronics') {
      document.getElementById('diag-electronics-questions').style.display = 'flex';
    } else {
      document.getElementById('diag-other-questions').style.display = 'flex';
    }

    step1.classList.remove('active');
    step2.classList.add('active');
  });

  btnBack2.addEventListener('click', () => {
    step2.classList.remove('active');
    step1.classList.add('active');
  });

  btnAnalyze.addEventListener('click', async () => {
    const policyId = parseInt(selectPolicy.value);
    const policy = state.policies.find(p => p.id === policyId);
    const desc = document.getElementById('txt-claim-desc').value;

    let answers = {};
    if (policy.policy_type === 'health') {
      answers = {
        preExistingDisease: document.getElementById('chk-health-ped').checked,
        activeWaitingPassed: document.getElementById('chk-health-ped-passed').checked,
        isNetworkHospital: document.getElementById('chk-health-network').checked,
        hoursNotified: parseInt(document.getElementById('num-health-hours').value) || 0
      };
    } else if (policy.policy_type === 'motor') {
      // Sobriety test logic bug fixed: underInfluence = !isSober
      answers = {
        hasValidLicense: document.getElementById('chk-motor-license').checked,
        underInfluence: !document.getElementById('chk-motor-sober').checked,
        filedFir: document.getElementById('chk-motor-fir').checked,
        immediateReporting: document.getElementById('chk-motor-immediate').checked,
        isTheft: desc.toLowerCase().includes('theft') || desc.toLowerCase().includes('stolen'),
        isMajorAccident: desc.toLowerCase().includes('accident') || desc.toLowerCase().includes('crash')
      };
    } else if (policy.policy_type === 'electronics') {
      answers = {
        isLiquidDamage: document.getElementById('chk-elec-liquid').checked,
        repairAttempted: document.getElementById('chk-elec-repair').checked
      };
    } else {
      answers = {
        delayInFiling: document.getElementById('chk-gen-delay').checked
      };
    }

    try {
      const response = await fetch('/api/claims/analyze', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ policyId, incidentDescription: desc, answers })
      });

      const result = await response.json();
      renderClaimAnalysisResult(result);

      step2.classList.remove('active');
      step3.classList.add('active');
    } catch (err) {
      console.error(err);
      alert("Error evaluating claim: " + err.message);
    }
  });

  btnReset.addEventListener('click', () => {
    // Reset forms
    document.getElementById('txt-claim-desc').value = '';
    document.getElementById('chk-health-ped').checked = false;
    document.getElementById('chk-health-ped-passed').checked = false;
    if (waitingGroup) {
      waitingGroup.style.display = 'none';
    }
    document.getElementById('chk-health-network').checked = true;
    if (hoursInput) {
      hoursInput.value = '12';
      hoursWarning.style.display = 'none';
      hoursNormal.style.display = 'block';
    }
    document.getElementById('chk-motor-license').checked = true;
    document.getElementById('chk-motor-sober').checked = true;
    document.getElementById('chk-motor-fir').checked = false;
    document.getElementById('chk-motor-immediate').checked = true;
    document.getElementById('chk-elec-liquid').checked = false;
    document.getElementById('chk-elec-repair').checked = false;
    document.getElementById('chk-gen-delay').checked = false;

    // Sync UI segmented controls
    syncSegmentedButtonsFromCheckboxes();

    step3.classList.remove('active');
    step1.classList.add('active');
  });
}

function renderClaimAnalysisResult(result) {
  // Score indicator text
  const scoreDisplay = document.getElementById('claim-result-score');
  scoreDisplay.textContent = `${result.score}%`;

  // Color text based on score
  if (result.score >= 80) scoreDisplay.style.color = 'var(--status-success)';
  else if (result.score >= 50) scoreDisplay.style.color = 'var(--primary)';
  else scoreDisplay.style.color = 'var(--status-error)';

  // Status badge
  const statusBadge = document.getElementById('claim-result-status');
  statusBadge.className = `analysis-verdict-badge ${result.status}`;
  statusBadge.textContent = result.status.replace('_', ' ').toUpperCase();

  // Explanations bullets
  const expList = document.getElementById('claim-result-explanations');
  expList.innerHTML = '';
  result.explanations.forEach(text => {
    const li = document.createElement('li');
    li.textContent = text;
    expList.appendChild(li);
  });

  // Recommendations bullets
  const recList = document.getElementById('claim-result-recommendations');
  recList.innerHTML = '';
  result.recommendations.forEach(text => {
    const li = document.createElement('li');
    li.textContent = text;
    recList.appendChild(li);
  });
}


/* ==========================================================================
   3. EXPERTS CONNECTIONS & LIVE CHAT SYSTEM
   ========================================================================== */

function renderProfessionals() {
  const typeFilter = document.querySelector('.expert-nav-tabs .tab-btn.active').getAttribute('data-type');
  
  if (typeFilter === 'bookings') {
    // Render consultation chat section
    document.getElementById('expert-directory-pane').classList.remove('active');
    document.getElementById('expert-consultations-pane').classList.add('active');
    renderConsultationList();
  } else {
    // Render directory grid
    document.getElementById('expert-consultations-pane').classList.remove('active');
    document.getElementById('expert-directory-pane').classList.add('active');
    renderExpertCards(typeFilter);
  }
}

function renderExpertCards(typeFilter) {
  const grid = document.getElementById('expert-cards-grid');
  grid.innerHTML = '';

  // Filter local state based on selected tab
  let filtered = state.experts;
  if (typeFilter !== 'all') {
    filtered = state.experts.filter(exp => exp.type === typeFilter);
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<p class="no-data-msg">No registered advisors match this filter.</p>';
    return;
  }

  filtered.forEach(exp => {
    const card = document.createElement('div');
    card.className = 'glass-card expert-card';

    // Initials helper for avatar placeholder
    const initials = exp.name.split(' ').map(n => n[0]).join('').replace('Adv.', 'A').replace('CA', 'CA');

    // Customize buttons depending on active logged role
    const isClient = state.currentUser.role === 'client';
    const actionButtons = isClient ? `
      <button class="secondary-btn" onclick="openChatWithExpert('${exp.id}')">Discuss Case</button>
      <button class="primary-btn" onclick="openBookingDialog('${exp.id}')">Book Slots</button>
    ` : `<span class="user-role-badge">Directory Profile</span>`;

    card.innerHTML = `
      <div class="expert-card-top">
        <div class="expert-avatar-placeholder">${initials}</div>
        <div class="expert-meta">
          <h3>${exp.name}</h3>
          <span class="expert-title">${exp.title}</span>
          <div class="expert-rating-row">
            <span class="star-icon">★</span>
            <strong>${exp.rating.toFixed(1)}</strong>
            <span>•</span>
            <span class="exp-tag">${exp.experience_years} years exp</span>
          </div>
        </div>
      </div>
      <div class="expert-specialization">Specializes in: ${exp.specialization}</div>
      <p class="expert-bio">${exp.bio}</p>
      <div class="expert-card-footer">
        <div class="expert-price">
          <span class="lbl">Consultation Fee</span>
          <span class="val">₹${exp.hourly_rate}/hr</span>
        </div>
        <div class="expert-actions-row">
          ${actionButtons}
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}

// Redirects direct message request to consultation chats list
window.openChatWithExpert = function(expertId) {
  // Find booking with this expert. If not booked, alert user to schedule slot first.
  const activeBooking = state.bookings.find(b => b.professional_id === parseInt(expertId));
  if (activeBooking) {
    jumpToConsultation(activeBooking.id);
  } else {
    alert("Before opening a case discussion, you must book an official consultation slot with the advisor.");
    openBookingDialog(expertId);
  }
};

// Open Book Modal dialog
window.openBookingDialog = function(id) {
  const exp = state.experts.find(e => e.id === parseInt(id));
  if (!exp) return;

  document.getElementById('book-expert-id').value = exp.id;
  document.getElementById('book-expert-title-display').textContent = exp.name;
  document.getElementById('book-expert-details-display').textContent = `${exp.title} | ${exp.specialization}`;

  // Populate time slots dropdown
  const slotSelect = document.getElementById('book-slot');
  slotSelect.innerHTML = '';
  exp.available_slots.forEach(slot => {
    const opt = document.createElement('option');
    opt.value = slot;
    opt.textContent = slot;
    slotSelect.appendChild(opt);
  });

  // Limit date choice to tomorrow onwards
  const today = new Date();
  today.setDate(today.getDate() + 1);
  const tomorrowStr = today.toISOString().split('T')[0];
  document.getElementById('book-date').value = tomorrowStr;
  document.getElementById('book-date').min = tomorrowStr;

  const dialog = document.getElementById('dialog-book');
  dialog.showModal();
};

/* Chat System views loading */
function renderConsultationList() {
  const sidebar = document.getElementById('chat-bookings-list');
  sidebar.innerHTML = '';

  if (state.bookings.length === 0) {
    sidebar.innerHTML = '<p class="no-data-msg">No active scheduled consultations.</p>';
    return;
  }

  state.bookings.forEach(booking => {
    const button = document.createElement('button');
    button.className = 'chat-booking-item';
    if (state.activeBookingId === booking.id) {
      button.classList.add('active');
    }

    const formattedDate = new Date(booking.date).toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
    const isClient = state.currentUser.role === 'client';
    const dispName = isClient ? booking.professional_name : booking.client_name;

    button.innerHTML = `
      <div class="item-header">
        <span class="name">${dispName}</span>
        <span class="date">${formattedDate}</span>
      </div>
      <div class="topic">${booking.description}</div>
    `;

    button.addEventListener('click', () => {
      // Toggle active states in list
      document.querySelectorAll('.chat-booking-item').forEach(btn => btn.classList.remove('active'));
      button.classList.add('active');
      
      loadConsultationChat(booking.id);
    });

    sidebar.appendChild(button);
  });
}

// Load Chat window for specific booking ID
async function loadConsultationChat(bookingId) {
  state.activeBookingId = parseInt(bookingId);
  
  // Show active chat window pane
  document.getElementById('chat-no-selection').style.display = 'none';
  const chatActive = document.getElementById('chat-active-window');
  chatActive.style.display = 'flex';

  const booking = state.bookings.find(b => b.id === state.activeBookingId);
  if (!booking) return;

  const isClient = state.currentUser.role === 'client';
  const dispName = isClient ? booking.professional_name : booking.client_name;
  const dispTitle = isClient ? (booking.type === 'ca' ? 'Chartered Accountant Consultation' : 'Advocate Consultation') : 'Client Case Room';

  document.getElementById('chat-recipient-name').textContent = dispName;
  document.getElementById('chat-consultation-title').textContent = booking.description;

  // Load message logs immediately
  await fetchAndRenderMessages();

  // Setup periodic refresh (polling) for simulated client-pro exchange
  if (state.chatInterval) clearInterval(state.chatInterval);
  state.chatInterval = setInterval(fetchAndRenderMessages, 4000);
}

// Fetch chat logs
async function fetchAndRenderMessages() {
  if (!state.activeBookingId) return;

  try {
    const res = await fetch(`/api/bookings/${state.activeBookingId}/messages`, { headers: getHeaders() });
    if (!res.ok) {
      // If error occurs, clear interval
      if (state.chatInterval) {
        clearInterval(state.chatInterval);
        state.chatInterval = null;
      }
      return;
    }
    const messages = await res.json();
    
    const chatContainer = document.getElementById('chat-messages-container');
    const isAtBottom = chatContainer.scrollHeight - chatContainer.clientHeight <= chatContainer.scrollTop + 50;

    chatContainer.innerHTML = '';
    messages.forEach(msg => {
      const isOutgoing = msg.sender_id === state.currentUser.id;
      const bubble = document.createElement('div');
      bubble.className = `chat-msg-bubble ${isOutgoing ? 'outgoing' : 'incoming'}`;
      
      const formattedTime = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      bubble.innerHTML = `
        <div class="chat-msg-text">${msg.message_text}</div>
        <div class="chat-msg-meta">${msg.sender_name} • ${formattedTime}</div>
      `;
      chatContainer.appendChild(bubble);
    });

    // Auto-scroll to bottom of conversation if user was already at bottom or on first load
    if (isAtBottom || chatContainer.children.length <= 2) {
      chatContainer.scrollTop = chatContainer.scrollHeight;
    }

  } catch (err) {
    console.error('Error fetching chat messages:', err);
  }
}


/* ==========================================================================
   4. CALCULATORS & FORMS LOGIC IMPLEMENTATIONS
   ========================================================================== */

function initFormsAndCalculators() {
  
  // Tab toggles inside Law & Finance info pane
  const eduTabs = document.querySelectorAll('.edu-nav-tabs .edu-tab-btn');
  eduTabs.forEach(btn => {
    btn.addEventListener('click', (e) => {
      eduTabs.forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      
      const target = btn.getAttribute('data-edu');
      document.querySelectorAll('.edu-article').forEach(art => {
        art.classList.remove('active');
      });
      document.getElementById(`edu-${target}-content`).classList.add('active');
    });
  });

  // Tab toggles inside Calculators panel
  const calcTabs = document.querySelectorAll('.calc-tabs .calc-tab-btn');
  calcTabs.forEach(btn => {
    btn.addEventListener('click', (e) => {
      calcTabs.forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      
      const target = btn.getAttribute('data-calc');
      document.querySelectorAll('.calc-panel').forEach(panel => {
        panel.classList.remove('active');
      });
      document.getElementById(`calc-${target}-panel`).classList.add('active');
    });
  });

  // Tab switcher in Expert hub directory
  const directoryTabs = document.querySelectorAll('.expert-nav-tabs .tab-btn');
  directoryTabs.forEach(btn => {
    btn.addEventListener('click', (e) => {
      directoryTabs.forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      
      // Stop polling when leaving chat bookings pane
      if (btn.getAttribute('data-type') !== 'bookings' && state.chatInterval) {
        clearInterval(state.chatInterval);
        state.chatInterval = null;
      }
      
      renderCurrentView();
    });
  });

  // Search advisor button
  const searchBtn = document.getElementById('btn-expert-search');
  if (searchBtn) {
    searchBtn.addEventListener('click', async () => {
      const query = document.getElementById('expert-search').value;
      const activeTab = document.querySelector('.expert-nav-tabs .tab-btn.active').getAttribute('data-type');
      const url = `/api/professionals?${activeTab !== 'all' && activeTab !== 'bookings' ? `type=${activeTab}&` : ''}query=${encodeURIComponent(query)}`;
      
      try {
        const res = await fetch(url, { headers: getHeaders() });
        const filteredResult = await res.json();
        // Update local experts cache and trigger render
        state.experts = filteredResult;
        renderExpertCards(activeTab === 'bookings' ? 'all' : activeTab);
      } catch (err) {
        console.error(err);
      }
    });
  }

  // 1. ADD / EDIT POLICY FORM SUBMIT
  const formPolicy = document.getElementById('form-policy');
  if (formPolicy) {
    formPolicy.addEventListener('submit', async (e) => {
      e.preventDefault();
      
      const editId = document.getElementById('policy-edit-id').value;
      const body = {
        policy_name: document.getElementById('policy-name').value,
        provider: document.getElementById('policy-provider').value,
        policy_type: document.getElementById('policy-type').value,
        coverage_amount: parseFloat(document.getElementById('policy-coverage').value),
        premium: parseFloat(document.getElementById('policy-premium').value),
        expiry_date: document.getElementById('policy-expiry').value,
        co_pay: document.getElementById('policy-copay').value || 'N/A',
        waiting_period: document.getElementById('policy-waiting').value || 'N/A',
        deductibles: document.getElementById('policy-deductible').value || 'N/A',
        exclusions: document.getElementById('policy-exclusions').value || 'N/A'
      };

      try {
        let res;
        if (editId) {
          // Edit policy API PUT
          res = await fetch(`/api/policies/${editId}`, {
            method: 'PUT',
            headers: getHeaders(),
            body: JSON.stringify(body)
          });
        } else {
          // Add policy API POST
          res = await fetch('/api/policies', {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(body)
          });
        }

        if (res.ok) {
          // Reset form fields
          formPolicy.reset();
          document.getElementById('policy-edit-id').value = '';
          document.getElementById('dialog-policy-title').textContent = 'Add New Policy to Tracker';
          
          // Close dialogue natively
          document.getElementById('dialog-policy').close();
          
          // Sync state and views
          await loadAppState();
          renderPolicies();
          renderDashboard();
        } else {
          const err = await res.json();
          alert("Error saving policy: " + err.error);
        }
      } catch (err) {
        console.error(err);
      }
    });
  }

  // 2. BOOK EXPERT FORM SUBMIT
  const formBook = document.getElementById('form-book');
  if (formBook) {
    formBook.addEventListener('submit', async (e) => {
      e.preventDefault();
      
      // Perform validation check first
      const descInput = document.getElementById('book-desc');
      if (descInput.value.length < 10) {
        descInput.classList.add('user-invalid-fallback');
        return;
      }
      descInput.classList.remove('user-invalid-fallback');

      const body = {
        professional_id: parseInt(document.getElementById('book-expert-id').value),
        date: document.getElementById('book-date').value,
        time_slot: document.getElementById('book-slot').value,
        description: descInput.value
      };

      try {
        const res = await fetch('/api/bookings', {
          method: 'POST',
          headers: getHeaders(),
          body: JSON.stringify(body)
        });

        if (res.ok) {
          formBook.reset();
          document.getElementById('dialog-book').close();
          
          // Show alert notification triggers
          alert("Consultation scheduled! Check your Dashboard and inbox chat panel.");

          // Sync state and views
          await loadAppState();
          renderDashboard();
        } else {
          const err = await res.json();
          alert("Error: " + err.error);
        }
      } catch (err) {
        console.error(err);
      }
    });
  }

  // 3. SEND CHAT MESSAGE SUBMIT
  const formChat = document.getElementById('chat-message-form');
  if (formChat) {
    formChat.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.activeBookingId) return;

      const textInput = document.getElementById('chat-message-text');
      const text = textInput.value;
      if (!text || text.trim() === '') return;

      try {
        const res = await fetch(`/api/bookings/${state.activeBookingId}/messages`, {
          method: 'POST',
          headers: getHeaders(),
          body: JSON.stringify({ message_text: text })
        });

        if (res.ok) {
          textInput.value = '';
          // Refresh list immediately
          await fetchAndRenderMessages();
        } else {
          const err = await res.json();
          alert(err.error);
        }
      } catch (err) {
        console.error(err);
      }
    });
  }

  /* CALCULATOR 1: INCOME TAX MATH ENGINE */
  const taxForm = document.getElementById('tax-calc-form');
  if (taxForm) {
    taxForm.addEventListener('submit', (e) => {
      e.preventDefault();
      
      const grossIncome = parseFloat(document.getElementById('tax-gross-income').value) || 0;
      const deductions80C = parseFloat(document.getElementById('tax-deductions').value) || 0;
      const deductions80D = parseFloat(document.getElementById('tax-medical-deductions').value) || 0;

      // 1. Calculate New Tax Regime (FY 2026-27 Slabs)
      // Slabs:
      // Up to 3,00,000: 0%
      // 3L - 6L: 5%
      // 6L - 9L: 10%
      // 9L - 12L: 15%
      // 12L - 15L: 20%
      // Above 15L: 30%
      // Standard Deduction: 75,000 flat (applied to salary earners)
      // Rebate under 87A: If net taxable income is <= 7,00,000, tax is fully rebated.
      
      const stdDeductionNew = 75000;
      let taxableIncomeNew = Math.max(0, grossIncome - stdDeductionNew);
      
      let baseTaxNew = 0;
      if (taxableIncomeNew > 1500000) {
        baseTaxNew += (taxableIncomeNew - 1500000) * 0.30 + (300000 * 0.20) + (300000 * 0.15) + (300000 * 0.10) + (300000 * 0.05);
      } else if (taxableIncomeNew > 1200000) {
        baseTaxNew += (taxableIncomeNew - 1200000) * 0.20 + (300000 * 0.15) + (300000 * 0.10) + (300000 * 0.05);
      } else if (taxableIncomeNew > 900000) {
        baseTaxNew += (taxableIncomeNew - 900000) * 0.15 + (300000 * 0.10) + (300000 * 0.05);
      } else if (taxableIncomeNew > 600000) {
        baseTaxNew += (taxableIncomeNew - 600000) * 0.10 + (300000 * 0.05);
      } else if (taxableIncomeNew > 300000) {
        baseTaxNew += (taxableIncomeNew - 300000) * 0.05;
      }
      
      // Apply 87A rebate for New regime
      let rebateNew = 0;
      if (taxableIncomeNew <= 700000) {
        rebateNew = baseTaxNew;
        baseTaxNew = 0;
      }
      
      const cessNew = baseTaxNew * 0.04;
      const totalTaxNew = baseTaxNew + cessNew;

      // 2. Calculate Old Tax Regime
      // Slabs:
      // Up to 2,50,000: 0%
      // 2.5L - 5L: 5%
      // 5L - 10L: 20%
      // Above 10L: 30%
      // Standard Deduction: 50,000 flat
      // Rebate under 87A: If net taxable income <= 5,00,000, tax is fully rebated. (rebate max 12500)
      
      const stdDeductionOld = 50000;
      // Deduct standard deduction + 80C + 80D
      const totalDeductionsOld = stdDeductionOld + Math.min(150000, deductions80C) + Math.min(75000, deductions80D);
      let taxableIncomeOld = Math.max(0, grossIncome - totalDeductionsOld);

      let baseTaxOld = 0;
      if (taxableIncomeOld > 1000000) {
        baseTaxOld += (taxableIncomeOld - 1000000) * 0.30 + (500000 * 0.20) + (250000 * 0.05);
      } else if (taxableIncomeOld > 500000) {
        baseTaxOld += (taxableIncomeOld - 500000) * 0.20 + (250000 * 0.05);
      } else if (taxableIncomeOld > 250000) {
        baseTaxOld += (taxableIncomeOld - 250000) * 0.05;
      }

      // Apply 87A rebate for Old regime
      let rebateOld = 0;
      if (taxableIncomeOld <= 500000) {
        rebateOld = baseTaxOld;
        baseTaxOld = 0;
      }

      const cessOld = baseTaxOld * 0.04;
      const totalTaxOld = baseTaxOld + cessOld;

      // Render Comparison Slabs
      document.getElementById('tax-new-value').textContent = `₹${Math.round(totalTaxNew).toLocaleString('en-IN')}`;
      document.getElementById('tax-new-rebate').textContent = rebateNew > 0 ? `₹${Math.round(rebateNew).toLocaleString('en-IN')}` : 'No (Income > ₹7L)';
      document.getElementById('tax-new-cess').textContent = `₹${Math.round(cessNew).toLocaleString('en-IN')}`;

      document.getElementById('tax-old-value').textContent = `₹${Math.round(totalTaxOld).toLocaleString('en-IN')}`;
      document.getElementById('tax-old-ded').textContent = `₹${totalDeductionsOld.toLocaleString('en-IN')}`;
      document.getElementById('tax-old-cess').textContent = `₹${Math.round(cessOld).toLocaleString('en-IN')}`;

      // Verdict
      const difference = Math.abs(totalTaxNew - totalTaxOld);
      const verdictEl = document.getElementById('tax-verdict-box');
      
      if (Math.round(totalTaxNew) === Math.round(totalTaxOld)) {
        verdictEl.innerHTML = `💡 Both regimes yield the exact same tax liability of <strong>₹${Math.round(totalTaxNew).toLocaleString('en-IN')}</strong>.`;
        verdictEl.style.backgroundColor = 'var(--status-info-bg)';
        verdictEl.style.borderColor = 'rgba(32, 128, 200, 0.2)';
      } else {
        const optimal = totalTaxNew < totalTaxOld ? 'New Regime' : 'Old Regime';
        verdictEl.innerHTML = `💡 The <strong>${optimal}</strong> saves you approximately <strong>₹${Math.round(difference).toLocaleString('en-IN')}</strong> in annual taxes.`;
        verdictEl.style.backgroundColor = 'var(--status-success-bg)';
        verdictEl.style.borderColor = 'rgba(24, 128, 56, 0.2)';
      }

      document.getElementById('tax-results-wrap').style.display = 'block';
    });
  }

  /* CALCULATOR 2: LOAN EMI ENGINE */
  const emiForm = document.getElementById('emi-calc-form');
  const emiRateSlider = document.getElementById('emi-rate-slider');
  const emiRateVal = document.getElementById('emi-rate-val');

  if (emiRateSlider) {
    emiRateSlider.addEventListener('input', (e) => {
      const rate = parseFloat(e.target.value);
      emiRateVal.textContent = rate.toFixed(1);
      
      // Usury Warning
      const usuryHint = document.getElementById('interest-usury-hint');
      if (rate >= 18) {
        usuryHint.style.display = 'block';
      } else {
        usuryHint.style.display = 'none';
      }
    });
  }

  if (emiForm) {
    emiForm.addEventListener('submit', (e) => {
      e.preventDefault();

      const principal = parseFloat(document.getElementById('emi-principal').value) || 0;
      const annualRate = parseFloat(emiRateSlider.value) || 0;
      const tenureYears = parseInt(document.getElementById('emi-tenure').value) || 0;

      // EMI Formula = P * r * (1 + r)^n / ((1 + r)^n - 1)
      const monthlyRate = annualRate / 12 / 100;
      const tenureMonths = tenureYears * 12;

      let emi = 0;
      if (monthlyRate === 0) {
        emi = principal / tenureMonths;
      } else {
        emi = principal * monthlyRate * Math.pow(1 + monthlyRate, tenureMonths) / (Math.pow(1 + monthlyRate, tenureMonths) - 1);
      }

      const totalRepay = emi * tenureMonths;
      const totalInterest = totalRepay - principal;

      // Display Estimates
      document.getElementById('emi-val-display').textContent = `₹${Math.round(emi).toLocaleString('en-IN')}`;
      document.getElementById('emi-interest-display').textContent = `₹${Math.round(totalInterest).toLocaleString('en-IN')}`;
      document.getElementById('emi-total-display').textContent = `₹${Math.round(totalRepay).toLocaleString('en-IN')}`;

      document.getElementById('emi-results-wrap').style.display = 'block';
    });
  }

  /* CALCULATOR 3: STAMP DUTY ENGINE */
  const stampForm = document.getElementById('stamp-calc-form');
  if (stampForm) {
    stampForm.addEventListener('submit', (e) => {
      e.preventDefault();

      const stateSelect = document.getElementById('stamp-state').value;
      const gender = document.getElementById('stamp-owner-gender').value;
      const cost = parseFloat(document.getElementById('stamp-prop-cost').value) || 0;

      let stampRate = 0.05;
      let regRate = 0.01;
      let maxRegFee = Infinity;

      if (stateSelect === 'delhi') {
        // Delhi: 4% Female, 6% Male, 5% Joint
        stampRate = gender === 'female' ? 0.04 : (gender === 'joint' ? 0.05 : 0.06);
        regRate = 0.01;
      } else if (stateSelect === 'maharashtra') {
        // Maharashtra: 5% Stamp duty + 1% Local Body Tax/Cess. Registration fee 1% capped at 30,000
        stampRate = 0.06; // 5% + 1%
        regRate = 0.01;
        maxRegFee = 30000;
      } else if (stateSelect === 'karnataka') {
        // Karnataka: 5% stamp duty + 2% Surcharge on Stamp Duty value (total 5.1% roughly). Registration 1%
        stampRate = 0.051;
        regRate = 0.01;
      } else if (stateSelect === 'tamilnadu') {
        // Tamil Nadu: 7% Stamp Duty + 2% Registration fee
        stampRate = 0.07;
        regRate = 0.02;
      }

      const stampFee = cost * stampRate;
      let regFee = cost * regRate;
      if (regFee > maxRegFee) {
        regFee = maxRegFee;
      }

      const totalFees = stampFee + regFee;

      // Display Calculations
      document.getElementById('stamp-duty-val').textContent = `₹${Math.round(stampFee).toLocaleString('en-IN')}`;
      document.getElementById('stamp-reg-val').textContent = `₹${Math.round(regFee).toLocaleString('en-IN')}`;
      document.getElementById('stamp-total-val').textContent = `₹${Math.round(totalFees).toLocaleString('en-IN')}`;

    });
  }
}

/* ==========================================================================
   AI POLICY ANALYZER FRONTEND SYSTEM
   ========================================================================== */

function initPolicyAnalyzer() {
  const tabBtnClaimHelper = document.getElementById('tab-btn-claim-helper');
  const tabBtnPolicyAnalyzer = document.getElementById('tab-btn-policy-analyzer');
  const tabClaimHelper = document.getElementById('tab-claim-helper');
  const tabPolicyAnalyzer = document.getElementById('tab-policy-analyzer');

  if (tabBtnClaimHelper && tabBtnPolicyAnalyzer && tabClaimHelper && tabPolicyAnalyzer) {
    tabBtnClaimHelper.addEventListener('click', () => {
      tabBtnClaimHelper.classList.add('active');
      tabBtnPolicyAnalyzer.classList.remove('active');
      tabClaimHelper.style.display = 'block';
      tabPolicyAnalyzer.style.display = 'none';
    });

    tabBtnPolicyAnalyzer.addEventListener('click', () => {
      tabBtnPolicyAnalyzer.classList.add('active');
      tabBtnClaimHelper.classList.remove('active');
      tabPolicyAnalyzer.style.display = 'block';
      tabClaimHelper.style.display = 'none';
    });
  }

  // Check Gemini Key Configuration
  fetch('/api/config')
    .then(res => res.json())
    .then(config => {
      const apiWarning = document.getElementById('analyzer-api-warning');
      if (apiWarning) {
        if (config && !config.hasGeminiKey) {
          apiWarning.style.display = 'flex';
        } else {
          apiWarning.style.display = 'none';
        }
      }
    })
    .catch(err => console.error("Error loading config for warning banner:", err));

  // Initialize upload state
  state.activePolicySummary = null;
  state.activePolicyFilename = null;
  state.policyChatHistory = [];

  const dropZone = document.getElementById('analyzer-upload-zone');
  const fileInput = document.getElementById('analyzer-file-input');
  const activeFileCard = document.getElementById('analyzer-active-file');
  const activeFileName = document.getElementById('active-file-name');
  const activeFileStatus = document.getElementById('active-file-status');
  const deleteActiveFileBtn = document.getElementById('btn-delete-active-file');
  const loader = document.getElementById('analyzer-loader');
  const resultsArea = document.getElementById('analyzer-results-area');
  const summaryContainer = document.getElementById('policy-summary-container');
  const chatMessages = document.getElementById('analyzer-chat-messages');
  const chatInput = document.getElementById('analyzer-chat-input');
  const chatSendBtn = document.getElementById('btn-analyzer-chat-send');

  if (!dropZone || !fileInput || !activeFileCard || !activeFileName || !activeFileStatus || !deleteActiveFileBtn || !loader || !resultsArea || !summaryContainer || !chatMessages || !chatInput || !chatSendBtn) {
    return;
  }

  // Trigger File Input Click on Drop Zone Click
  dropZone.addEventListener('click', () => {
    fileInput.click();
  });

  // Handle File Input Change
  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      handleFileSelect(fileInput.files[0]);
    }
  });

  // Drag and Drop Events
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });

  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  });

  // Reset file/analysis state
  function resetFileState() {
    state.activePolicySummary = null;
    state.activePolicyFilename = null;
    state.policyChatHistory = [];
    fileInput.value = '';
    activeFileCard.style.display = 'none';
    loader.style.display = 'none';
    resultsArea.style.display = 'none';
    dropZone.style.display = 'block';
  }

  deleteActiveFileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    resetFileState();
  });

  // File Select Handler
  async function handleFileSelect(file) {
    if (!file) return;

    // File check: max 2MB
    if (file.size > 2 * 1024 * 1024) {
      alert("File exceeds size limit of 2MB.");
      fileInput.value = '';
      return;
    }

    // PDF only
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      alert("Only PDF files are supported.");
      fileInput.value = '';
      return;
    }

    // Set uploading UI
    activeFileName.textContent = file.name;
    activeFileStatus.textContent = 'Uploading...';
    dropZone.style.display = 'none';
    activeFileCard.style.display = 'flex';
    loader.style.display = 'flex';
    resultsArea.style.display = 'none';

    // Prepare Multipart form
    const formData = new FormData();
    formData.append('policy_file', file);

    try {
      const response = await fetch('/api/policies/analyze/upload', {
        method: 'POST',
        headers: {
          'x-user-id': localStorage.getItem('lawnfin_userId') || ''
        },
        body: formData
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Upload failed.');
      }

      const data = await response.json();
      state.activePolicySummary = data.summary;
      state.activePolicyFilename = data.filename;
      state.policyChatHistory = [];

      // Render summary html
      summaryContainer.innerHTML = renderMarkdown(data.summary);
      activeFileStatus.textContent = 'Analysis Completed';

      // Reset chat container
      resetChatArea();

      // Show results
      loader.style.display = 'none';
      resultsArea.style.display = 'block';

      // Set Subtab active state
      selectSubtab('summary');
    } catch (err) {
      console.error(err);
      alert("AI analysis error: " + err.message);
      resetFileState();
    }
  }

  // Results subtab switching
  const subtabBtnSummary = document.getElementById('subtab-btn-summary');
  const subtabBtnChat = document.getElementById('subtab-btn-chat');
  const subtabContentSummary = document.getElementById('subtab-content-summary');
  const subtabContentChat = document.getElementById('subtab-content-chat');

  function selectSubtab(tab) {
    if (tab === 'summary') {
      subtabBtnSummary.classList.add('active');
      subtabBtnChat.classList.remove('active');
      subtabContentSummary.classList.add('active');
      subtabContentSummary.style.display = 'block';
      subtabContentChat.classList.remove('active');
      subtabContentChat.style.display = 'none';
    } else {
      subtabBtnChat.classList.add('active');
      subtabBtnSummary.classList.remove('active');
      subtabContentChat.classList.add('active');
      subtabContentChat.style.display = 'block';
      subtabContentSummary.classList.remove('active');
      subtabContentSummary.style.display = 'none';
    }
  }

  if (subtabBtnSummary && subtabBtnChat && subtabContentSummary && subtabContentChat) {
    subtabBtnSummary.addEventListener('click', () => selectSubtab('summary'));
    subtabBtnChat.addEventListener('click', () => selectSubtab('chat'));
  }

  // Chat message rendering helpers
  function resetChatArea() {
    chatMessages.innerHTML = `
      <div class="chat-message system">
        <div class="message-content">
          I have analyzed this document. Feel free to ask me questions like:
          <ul>
            <li>Is maternity cover included?</li>
            <li>What is the co-payment percentage?</li>
            <li>What is the waiting period for pre-existing diseases?</li>
          </ul>
        </div>
      </div>
    `;
  }

  function appendChatMessage(role, content, isHtml = false) {
    const bubble = document.createElement('div');
    bubble.className = `chat-message ${role}`;
    const wrap = document.createElement('div');
    wrap.className = 'message-content';
    if (isHtml) {
      wrap.innerHTML = content;
    } else {
      wrap.innerHTML = renderMarkdown(content);
    }
    bubble.appendChild(wrap);
    chatMessages.appendChild(bubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return bubble;
  }

  // Chat send event
  async function sendChatMessage() {
    const text = chatInput.value.trim();
    if (!text) return;

    chatInput.value = '';
    appendChatMessage('user', text);
    state.policyChatHistory.push({ role: 'user', content: text });

    // Add animated typing bubble
    const typingBubble = appendChatMessage('assistant', '<div class="typing-dots"><span></span><span></span><span></span></div>', true);

    try {
      const response = await fetch('/api/policies/analyze/chat', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          message: text,
          history: state.policyChatHistory
        })
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Failed to get answer.');
      }

      const data = await response.json();
      typingBubble.remove();
      appendChatMessage('assistant', data.response);
      state.policyChatHistory.push({ role: 'assistant', content: data.response });
    } catch (err) {
      console.error(err);
      typingBubble.remove();
      appendChatMessage('assistant', `⚠️ Error: ${err.message}`);
    }
  }

  chatSendBtn.addEventListener('click', sendChatMessage);
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      sendChatMessage();
    }
  });
}

function renderMarkdown(md) {
  if (!md) return '';
  const lines = md.split('\n');
  let html = '';
  let inList = false;

  for (let line of lines) {
    line = line.trim();
    if (!line) {
      if (inList) {
        html += '</ul>';
        inList = false;
      }
      continue;
    }

    // Headers
    if (line.startsWith('### ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h3>${escapeHtml(line.slice(4))}</h3>`;
    } else if (line.startsWith('## ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h2>${escapeHtml(line.slice(3))}</h2>`;
    } else if (line.startsWith('# ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h1>${escapeHtml(line.slice(2))}</h1>`;
    } 
    // Bullet Lists
    else if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) {
        html += '<ul>';
        inList = true;
      }
      html += `<li>${parseInlineMarkdown(line.slice(2))}</li>`;
    } 
    // Normal paragraphs
    else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<p>${parseInlineMarkdown(line)}</p>`;
    }
  }

  if (inList) {
    html += '</ul>';
  }

  return html;
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseInlineMarkdown(text) {
  let escaped = escapeHtml(text);
  // Bold: **text**
  escaped = escaped.replace(/\*\*(.*?)\*\"/g, '<strong>$1</strong>');
  // Italic: *text* or _text_
  escaped = escaped.replace(/\*(.*?)\*/g, '<em>$1</em>');
  escaped = escaped.replace(/_(.*?)_/g, '<em>$1</em>');
  // Code: `code`
  escaped = escaped.replace(/`(.*?)`/g, '<code>$1</code>');
  return escaped;
}
