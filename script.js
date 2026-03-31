/**
 * ═══════════════════════════════════════════════
 * GATE2BLOCK — script.js  (Full-Stack Version)
 * All data operations replaced with backend API calls.
 * Real-time updates via Socket.io.
 * ═══════════════════════════════════════════════
 */

'use strict';

/* ══════════════════════════════════════════
   CONFIG
   Change API_BASE to your deployed backend URL
   e.g. 'https://gate2block-api.onrender.com'
══════════════════════════════════════════ */
const API_BASE = 'https://gate2block-backend.onrender.com';

/* ══════════════════════════════════════════
   SESSION STORAGE
   Uses localStorage so session persists when tab/browser is closed.
   Case 1: User logs out  → token cleared → must enter OTP to login again.
   Case 2: User closes tab → token kept   → auto-logged in on next visit.
══════════════════════════════════════════ */
let _token = localStorage.getItem('g2b_token') || null;
let _user = JSON.parse(localStorage.getItem('g2b_user') || 'null');
let _socket = null; // Socket.io instance

// PART 5: Polling interval reference — so we can clear it on logout
let _pollInterval = null;

function saveSession(token, user) {
  _token = token;
  _user = user;
  localStorage.setItem('g2b_token', token);
  localStorage.setItem('g2b_user', JSON.stringify(user));
}

function clearSession() {
  // Called on logout — clears token so next visit requires OTP
  _token = null;
  _user = null;
  localStorage.removeItem('g2b_token');
  localStorage.removeItem('g2b_user');
}

function getToken() { return _token; }
function getUser() { return _user; }

/* ══════════════════════════════════════════
   API HELPER
   Wraps fetch with auth header + JSON parsing
   PART 3: Built-in retry logic — retries once after 2s on network failure
══════════════════════════════════════════ */

/**
 * Makes an authenticated API request with automatic retry.
 * @param {string} path      - e.g. '/api/login'
 * @param {string} method    - HTTP method
 * @param {object} [body]    - Request body (auto-serialized to JSON)
 * @param {number} [retries] - Number of retry attempts (default: 1)
 * @returns {object}         - Parsed JSON response
 * @throws {Error}           - With .message from server or network
 */
async function api(path, method = 'GET', body = null, retries = 1) {
  const headers = { 'Content-Type': 'application/json' };
  if (_token) headers['Authorization'] = `Bearer ${_token}`;

  const opts = { method, headers };
  if (body) opts.body = JSON.stringify(body);

  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    // PART 3: Wait 2 seconds before retrying (not on first attempt)
    if (attempt > 0) {
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, opts);
    } catch (err) {
      lastError = new Error('Cannot connect to server. Check your internet connection.');
      // PART 3: On network failure, retry instead of immediately throwing
      if (attempt < retries) {
        console.warn(`[API] Network error on attempt ${attempt + 1}, retrying in 2s...`, path);
        continue;
      }
      throw lastError;
    }

    const data = await res.json().catch(() => ({}));

    // PART 3: Retry on 503 (server busy / DB timeout) — these are transient
    if (res.status === 503 && attempt < retries) {
      console.warn(`[API] 503 on attempt ${attempt + 1}, retrying in 2s...`, path);
      lastError = new Error(data.message || 'Server busy, retrying...');
      continue;
    }

    if (!res.ok) {
      throw new Error(data.message || `Server error (${res.status})`);
    }
    return data;
  }

  throw lastError || new Error('Request failed after retries.');
}

/* ══════════════════════════════════════════
   TOAST  &  LOADING  HELPERS
══════════════════════════════════════════ */
let _toastTimer = null;

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  void toast.offsetWidth;
  toast.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.classList.add('hidden'), 300);
  }, 3000);
}

function setProcessing(visible, text = 'Processing…') {
  document.getElementById('processing-text').textContent = text;
  document.getElementById('processing-modal').classList.toggle('hidden', !visible);
}

function showSuccess(title, msg) {
  document.getElementById('success-title').textContent = title;
  document.getElementById('success-msg').textContent = msg;
  document.getElementById('success-modal').classList.remove('hidden');
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

/* ══════════════════════════════════════════
   THEME
══════════════════════════════════════════ */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('g2b_theme', theme);
  document.getElementById('theme-toggle').textContent = theme === 'dark' ? '🌙' : '☀️';
  const lbl = document.getElementById('profile-theme-label');
  if (lbl) lbl.textContent = theme === 'dark' ? 'Dark' : 'Light';
}

function toggleTheme() {
  const cur = localStorage.getItem('g2b_theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
document.getElementById('profile-theme-toggle').addEventListener('click', toggleTheme);

/* ══════════════════════════════════════════
   AUTH PAGE ROUTING
══════════════════════════════════════════ */
function showAuthPage(page) {
  document.querySelectorAll('.auth-page').forEach(p => p.classList.remove('active'));
  document.getElementById(page + '-page').classList.add('active');
}

function showApp() {
  document.getElementById('auth-wrapper').classList.add('hidden');
  document.getElementById('app-wrapper').classList.remove('hidden');
  connectSocket();
  refreshProfile();
  renderAllTabs();
  // PART 5: Start polling at 5 second interval (reduced from 2s)
  startPolling();
  // Recover any payment that completed but request wasn't created
  recoverPendingPayment();
  // Show notification prompt banner if not yet granted
  requestNotificationPermission();
  // Clear old dismissed key so existing users see the banner again
  // (old key was g2b_notif_dismissed, new logic uses g2b_notif_perm_dismissed)
  localStorage.removeItem('g2b_notif_dismissed');
  // Show in-app notification enable banner after short delay
  setTimeout(showNotifPromptBanner, 2000);
}

// PART 5: Polling — refresh available requests every 5 seconds
// Socket.io handles instant updates; polling is a safety net fallback
function startPolling() {
  stopPolling(); // clear any existing interval first
  _pollInterval = setInterval(() => {
    // Only poll the active tab to reduce server load
    const activeTab = document.querySelector('.tab-btn.active');
    if (!activeTab) return;
    const tab = activeTab.dataset.tab;
    if (tab === 'available') renderAvailableRequests();
    else if (tab === 'active') renderActiveDeliveries();
    else if (tab === 'myorders') renderMyOrders();
  }, 5000); // PART 5: 5 seconds instead of 2 seconds
}

function stopPolling() {
  if (_pollInterval) {
    clearInterval(_pollInterval);
    _pollInterval = null;
  }
}

// Checks if there's a completed payment with no delivery request
// and triggers request creation automatically
async function recoverPendingPayment() {
  const raw = localStorage.getItem('g2b_pending_payment');
  if (!raw) return;

  let pending;
  try { pending = JSON.parse(raw); } catch (e) { localStorage.removeItem('g2b_pending_payment'); return; }

  // Ignore if older than 2 hours — too stale to recover
  const TWO_HOURS = 2 * 60 * 60 * 1000;
  if (Date.now() - pending.timestamp > TWO_HOURS) {
    localStorage.removeItem('g2b_pending_payment');
    return;
  }

  console.log('[Recovery] Found pending payment, checking if request exists...');

  try {
    // Check if request already exists in My Orders
    const data = await api('/api/my-requests');
    const requests = data.requests || [];
    const alreadyCreated = requests.some(r => r.razorpayOrderId === pending.orderId);

    if (alreadyCreated) {
      console.log('[Recovery] Request already exists, clearing pending payment');
      localStorage.removeItem('g2b_pending_payment');
      return;
    }

    console.log('[Recovery] Request missing, triggering recovery...');
    showToast('Recovering your previous order...');

    const resp = await fetch(`${API_BASE}/recover-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getToken() },
      body: JSON.stringify({ orderId: pending.orderId }),
    });
    const result = await resp.json();

    if (result.success) {
      localStorage.removeItem('g2b_pending_payment');
      showToast('Your previous order has been recovered!');
      renderMyOrders();
      renderAvailableRequests();
    } else {
      console.warn('[Recovery] Failed:', result.message);
    }
  } catch (err) {
    console.warn('[Recovery] Error:', err.message);
  }
}

function showAuth() {
  document.getElementById('app-wrapper').classList.add('hidden');
  document.getElementById('auth-wrapper').classList.remove('hidden');
  stopPolling(); // PART 5: stop polling on logout
  if (_socket) { _socket.disconnect(); _socket = null; }
  showAuthPage('login');
}

document.getElementById('go-signup').addEventListener('click', e => { e.preventDefault(); showAuthPage('signup'); });
document.getElementById('go-login').addEventListener('click', e => { e.preventDefault(); showAuthPage('login'); });

/* ══════════════════════════════════════════
   SOCKET.IO — real-time updates
   PART 6: Socket events drive instant UI updates
   Polling at 5s is only a fallback safety net
══════════════════════════════════════════ */
function connectSocket() {
  // Load Socket.io client from the backend server
  if (typeof io === 'undefined') {
    const script = document.createElement('script');
    script.src = `${API_BASE}/socket.io/socket.io.js`;
    script.onload = () => initSocket();
    document.head.appendChild(script);
  } else {
    initSocket();
  }
}

function initSocket() {
  _socket = io(API_BASE, { transports: ['websocket', 'polling'] });

  // PART 6: New delivery request posted → refresh Available tab + notify all OTHER users
  _socket.on('new_request', (data) => {
    renderAvailableRequests();

    // Skip alert for the person who placed the request
    const currentUser = getUser();
    if (data && data.requesterId && currentUser && data.requesterId === currentUser.id) {
      return;
    }

    const block = (data && data.blockName) ? data.blockName : 'a block';
    showNewRequestAlert(block);
  });

  // PART 6: A request was accepted → remove from Available tab instantly
  _socket.on('request_accepted', ({ requestId }) => {
    const card = document.getElementById('req-card-' + requestId);
    if (card) card.remove();
    checkEmptyState('available-requests-list');
  });

  // PART 6: Deliverer marked order as delivered → refresh My Orders instantly
  _socket.on('request_delivered', ({ requesterId }) => {
    if (getUser() && getUser().id === requesterId) {
      renderMyOrders();
      showToast('🚀 Your order has been delivered! Please confirm.');
    }
  });

  // PART 6: Request rejected — re-add to available list instantly
  _socket.on('request_rejected', () => {
    renderAvailableRequests();
  });

  // PART 6: Delivery confirmed — update active tab + wallet instantly
  _socket.on('delivery_confirmed', ({ delivererId }) => {
    if (getUser() && getUser().id === delivererId) {
      renderActiveDeliveries();
      refreshProfile();
      showToast('🎉 Customer confirmed! Collect ₹10 cash from the requester.');
    }
  });

  // PART 6: Socket reconnect — re-fetch data in case we missed events while disconnected
  _socket.on('reconnect', () => {
    console.log('[Socket] Reconnected — refreshing data');
    const activeTab = document.querySelector('.tab-btn.active');
    if (activeTab) renderTab(activeTab.dataset.tab);
  });
}

/** After removing a card, show empty state if list is now empty */
function checkEmptyState(containerId) {
  const container = document.getElementById(containerId);
  if (container && container.querySelectorAll('.request-card').length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🛵</span>
        <p>No delivery requests right now</p>
        <small>Check back soon!</small>
      </div>`;
  }
}

/* ══════════════════════════════════════════
   LOGIN FLOW
══════════════════════════════════════════ */

// Send OTP for login
document.getElementById('send-otp-btn').addEventListener('click', async () => {
  clearFieldError('login-email-error');
  const email = document.getElementById('login-email').value.trim();
  if (!email) return setFieldError('login-email-error', 'Email is required.');

  const btn = document.getElementById('send-otp-btn');
  btn.disabled = true;
  btn.textContent = 'Sending…';

  try {
    await api('/api/send-otp', 'POST', { email, purpose: 'login' });
    document.getElementById('otp-section').classList.remove('hidden');
    showToast('✅ OTP sent! Check your email inbox and spam folder.');
  } catch (err) {
    setFieldError('login-email-error', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send OTP';
  }
});

// Login submit
document.getElementById('login-btn').addEventListener('click', async () => {
  clearFieldError('login-email-error');
  clearFieldError('login-otp-error');

  const email = document.getElementById('login-email').value.trim();
  const otp = document.getElementById('login-otp').value.trim();

  if (!email) return setFieldError('login-email-error', 'Email is required.');
  if (!otp) return setFieldError('login-otp-error', 'Enter the OTP.');

  setProcessing(true, 'Logging in…');
  try {
    const data = await api('/api/login', 'POST', { email, otp });
    saveSession(data.token, data.user);
    setProcessing(false);
    showApp();
  } catch (err) {
    setProcessing(false);
    setFieldError('login-otp-error', err.message);
  }
});

/* ══════════════════════════════════════════
   SIGNUP FLOW
══════════════════════════════════════════ */

// Send OTP for signup
document.getElementById('signup-send-otp-btn').addEventListener('click', async () => {
  ['signup-name-error', 'signup-mobile-error', 'signup-email-error'].forEach(clearFieldError);

  const name = document.getElementById('signup-name').value.trim();
  const mobile = document.getElementById('signup-mobile').value.trim();
  const email = document.getElementById('signup-email').value.trim();

  if (!name) return setFieldError('signup-name-error', 'Name is required.');
  if (!mobile || !/^[6-9]\d{9}$/.test(mobile))
    return setFieldError('signup-mobile-error', 'Enter a valid 10-digit mobile number.');
  if (!email) return setFieldError('signup-email-error', 'Email is required.');

  const btn = document.getElementById('signup-send-otp-btn');
  btn.disabled = true;
  btn.textContent = 'Sending…';

  try {
    await api('/api/send-otp', 'POST', { email, purpose: 'signup' });
    document.getElementById('signup-otp-section').classList.remove('hidden');
    showToast('✅ OTP sent! Check your email inbox and spam folder.');
  } catch (err) {
    setFieldError('signup-email-error', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send OTP';
  }
});

// Signup submit
document.getElementById('signup-btn').addEventListener('click', async () => {
  ['signup-name-error', 'signup-mobile-error', 'signup-email-error', 'signup-block-error', 'signup-otp-error']
    .forEach(clearFieldError);

  const name = document.getElementById('signup-name').value.trim();
  const phone = document.getElementById('signup-mobile').value.trim();
  const email = document.getElementById('signup-email').value.trim();
  const otp = document.getElementById('signup-otp').value.trim();
  const blockNumber = document.getElementById('signup-block').value;

  if (!name) return setFieldError('signup-name-error', 'Name is required.');
  if (!phone) return setFieldError('signup-mobile-error', 'Mobile is required.');
  if (!email) return setFieldError('signup-email-error', 'Email is required.');
  if (!blockNumber) return setFieldError('signup-block-error', 'Please select your block number.');
  if (!otp) return setFieldError('signup-otp-error', 'Enter the OTP.');

  setProcessing(true, 'Creating account…');
  try {
    const data = await api('/api/signup', 'POST', { name, phone, email, otp, blockNumber });
    saveSession(data.token, data.user);
    setProcessing(false);
    showApp();
    showToast(`Welcome to Gate2Block, ${data.user.name}! 🎉`);
  } catch (err) {
    setProcessing(false);
    setFieldError('signup-otp-error', err.message);
  }
});

/* ══════════════════════════════════════════
   FIELD ERROR HELPERS
══════════════════════════════════════════ */
function setFieldError(id, msg) {
  const el = document.getElementById(id);
  if (el) el.textContent = msg;
}
function clearFieldError(id) {
  const el = document.getElementById(id);
  if (el) el.textContent = '';
}

/* ══════════════════════════════════════════
   PROFILE & NAV UI
══════════════════════════════════════════ */
async function refreshProfile() {
  try {
    const data = await api('/api/profile');
    // Update localStorage cache with latest from server
    _user = { ..._user, ...data.user, id: data.user._id };
    localStorage.setItem('g2b_user', JSON.stringify(_user));
    updateNavUI();
  } catch (err) {
    // Token expired or invalid — clear session and redirect to login
    if (err.message && (
      err.message.toLowerCase().includes('expired') ||
      err.message.toLowerCase().includes('invalid token') ||
      err.message.toLowerCase().includes('not authenticated')
    )) {
      console.warn('Session expired. Redirecting to login.');
      clearSession();
      showAuth();
      showToast('Your session expired. Please log in again.');
    } else {
      console.warn('Profile refresh failed:', err.message);
    }
  }
}

function updateNavUI() {
  const user = getUser();
  if (!user) return;

  const initial = (user.name || 'U').charAt(0).toUpperCase();
  document.getElementById('nav-avatar').textContent = initial;
  document.getElementById('profile-avatar-big').textContent = initial;
  document.getElementById('wallet-balance').textContent = '₹' + (user.balance || 0);

  document.getElementById('pf-name').textContent = user.name || '—';
  document.getElementById('pf-phone').textContent = user.phone || '—';
  document.getElementById('pf-email').textContent = user.email || '—';
  document.getElementById('pf-block').textContent = user.blockNumber || '—';

  document.getElementById('stat-requests').textContent = user.totalRequests || 0;
  document.getElementById('stat-earned').textContent = '₹' + (user.totalEarned || 0);
}

// Profile modal open/close
document.getElementById('nav-profile-btn').addEventListener('click', () => {
  refreshProfile().then(updateNavUI);
  openModal('profile-modal');
  updateNotifBtn(); // refresh notification button state
});
document.getElementById('close-profile-modal').addEventListener('click', () => closeModal('profile-modal'));

// Logout
document.getElementById('logout-btn').addEventListener('click', () => {
  closeModal('profile-modal');
  clearSession();
  showAuth();
  showToast('Logged out successfully.');
});

// Close profile modal on overlay click
document.getElementById('profile-modal').addEventListener('click', function (e) {
  if (e.target === this) closeModal('profile-modal');
});

/* ══════════════════════════════════════════
   TAB NAVIGATION
══════════════════════════════════════════ */
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    renderTab(btn.dataset.tab);
  });
});

function renderTab(tab) {
  switch (tab) {
    case 'available': renderAvailableRequests(); break;
    case 'active': renderActiveDeliveries(); break;
    case 'myorders': renderMyOrders(); break;
    case 'payments': renderPayments(); break;
    case 'help':      /* static content */       break;
  }
}

function renderAllTabs() {
  setupRequestFormWatcher();
  renderAvailableRequests();
  renderActiveDeliveries();
  renderMyOrders();
  renderPayments();
  updateNavUI();
}

/* ══════════════════════════════════════════
   TAB 1: REQUEST DELIVERY + RAZORPAY PAYMENT
══════════════════════════════════════════ */
function setupRequestFormWatcher() {
  ['req-block', 'req-restaurant', 'req-food', 'req-arrival-time'].forEach(id => {
    document.getElementById(id).addEventListener('input', checkRequestForm);
    document.getElementById(id).addEventListener('change', checkRequestForm);
  });
}

function checkRequestForm() {
  const block = document.getElementById('req-block').value;
  const rest = document.getElementById('req-restaurant').value.trim();
  const food = document.getElementById('req-food').value.trim();
  const arrivalTime = document.getElementById('req-arrival-time').value.trim();
  document.getElementById('payment-banner').classList.toggle('hidden', !(block && rest && food && arrivalTime));
}

// PAY button — triggers Razorpay checkout
document.getElementById('pay-btn').addEventListener('click', async () => {
  const block = document.getElementById('req-block').value;
  const rest = document.getElementById('req-restaurant').value.trim();
  const food = document.getElementById('req-food').value.trim();
  const arrivalTime = document.getElementById('req-arrival-time').value.trim();

  if (!block || !rest || !food || !arrivalTime) {
    showToast('Please fill all fields including arrival time.');
    return;
  }

  setProcessing(true, 'Creating payment order…');

  try {
    // Step 1: Create Razorpay order — send form data so backend stores in notes
    const orderData = await api('/api/create-payment', 'POST', {
      blockName: block,
      restaurantName: rest,
      foodDetails: food,
      foodArrivalTime: arrivalTime,
    });
    setProcessing(false);

    // Step 2: Open Razorpay checkout popup
    openRazorpayCheckout(orderData, { block, rest, food, arrivalTime });
  } catch (err) {
    setProcessing(false);
    const msg = err.message || 'Payment failed. Please try again.';
    showToast('⚠️ ' + msg);
    console.error('[Payment Error]', err);
  }
});

/**
 * Opens the Razorpay checkout UI.
 * On success, verifies the payment signature and then creates the delivery request.
 */
function openRazorpayCheckout(orderData, formData) {
  const user = getUser();

  // Save pending payment to localStorage BEFORE opening Razorpay
  localStorage.setItem('g2b_pending_payment', JSON.stringify({
    orderId: orderData.order.id,
    blockName: formData.block,
    restaurantName: formData.rest,
    foodDetails: formData.food,
    arrivalTime: formData.arrivalTime,
    timestamp: Date.now(),
  }));

  const options = {
    key: orderData.keyId,
    amount: orderData.order.amount,   // in paise
    currency: orderData.order.currency,
    name: 'Gate2Block',
    description: 'Platform Fee — ₹3',
    order_id: orderData.order.id,
    prefill: {
      name: user.name,
      email: user.email,
      contact: user.phone,
    },
    theme: { color: '#f0c040' },

    handler: async function (response) {
      // Step 3: Verify payment + create request in ONE backend call
      setProcessing(true, 'Confirming your order…');
      try {
        await api('/api/payment-success', 'POST', {
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
        });

        // Reset form fields
        document.getElementById('req-block').value = '';
        document.getElementById('req-restaurant').value = '';
        document.getElementById('req-food').value = '';
        document.getElementById('req-arrival-time').value = '';
        document.getElementById('payment-banner').classList.add('hidden');

        // Clear pending payment since it succeeded
        localStorage.removeItem('g2b_pending_payment');

        setProcessing(false);
        showSuccess('Order Placed!', 'Your delivery request is live.');
        renderMyOrders();
        renderAvailableRequests();
        refreshProfile();
      } catch (err) {
        setProcessing(false);
        showToast('Payment verification failed: ' + err.message);
      }
    },

    modal: {
      ondismiss: () => showToast('Payment cancelled.'),
    },
  };

  const rzp = new Razorpay(options);
  rzp.on('payment.failed', (response) => {
    showToast('Payment failed: ' + response.error.description);
  });
  rzp.open();
}

// Success modal OK button → go to My Orders
document.getElementById('success-ok-btn').addEventListener('click', () => {
  closeModal('success-modal');
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
  document.querySelector('[data-tab="myorders"]').classList.add('active');
  document.getElementById('tab-myorders').classList.add('active');
  renderMyOrders();
});

/* ══════════════════════════════════════════
   TAB 2: AVAILABLE REQUESTS
══════════════════════════════════════════ */
// PART 3: retryCount tracks consecutive failures to show appropriate message
let _availableRetryCount = 0;

async function renderAvailableRequests() {
  const container = document.getElementById('available-requests-list');

  // PART 3: Only show loading spinner on first load — not on silent background refresh
  if (_availableRetryCount === 0 && !container.querySelector('.request-card')) {
    container.innerHTML = loadingHTML('🛵');
  }

  try {
    const data = await api('/api/delivery-requests');
    _availableRetryCount = 0; // reset on success
    const requests = data.requests || [];

    if (!requests.length) {
      container.innerHTML = emptyStateHTML('🛵', 'No delivery requests right now', 'Check back soon!');
      return;
    }

    container.innerHTML = requests.map(r => `
      <div class="request-card" id="req-card-${r._id}">
        <div class="card-header">
          <span class="card-requester">${escHtml(r.requesterName)}</span>
          <span class="card-block-badge">${escHtml(r.blockName)}</span>
        </div>
        <div class="card-body">
          <div class="card-row">
            <span class="cr-icon">⏱️</span>
            <span class="cr-label">Arrives in</span>
            <span class="cr-text">${escHtml(r.foodArrivalTime || 'Not specified')}</span>
          </div>
        </div>
        <div class="card-footer">
          <span class="earn-badge">Earn ₹10</span>
          <button class="btn-accept" onclick="acceptRequest('${r._id}')">ACCEPT</button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    _availableRetryCount++;
    // PART 3: Don't show fatal error — show retry message instead
    // Only replace content if currently showing a hard error or loading state
    if (!container.querySelector('.request-card')) {
      container.innerHTML = retryHTML('🛵', 'Refreshing requests…', _availableRetryCount);
    }
    console.warn('[renderAvailableRequests] Error (attempt ' + _availableRetryCount + '):', err.message);
  }
}

window.acceptRequest = async (requestId) => {
  // Optimistically disable the button to prevent double-clicks
  const btn = document.querySelector(`#req-card-${requestId} .btn-accept`);
  if (btn) { btn.disabled = true; btn.textContent = 'Accepting…'; }

  try {
    await api('/api/accept-request', 'POST', { requestId });
    showToast('🎉 Request accepted! Go pick it up.');
    renderAvailableRequests();
    renderActiveDeliveries();
  } catch (err) {
    // PART 1 + PART 7: "already accepted" is a clean 409 — show as toast, not error screen
    showToast(err.message);
    // Re-enable button or refresh the list if the request is gone
    if (err.message && err.message.toLowerCase().includes('already accepted')) {
      // Remove the card since it's no longer available
      const card = document.getElementById('req-card-' + requestId);
      if (card) card.remove();
      checkEmptyState('available-requests-list');
    } else if (btn) {
      btn.disabled = false;
      btn.textContent = 'ACCEPT';
    }
  }
};

/* ══════════════════════════════════════════
   TAB 3: ACTIVE DELIVERIES
   PART 4: On load, fetch from /my-active-deliveries
   so workers never lose their active deliveries on page reload
══════════════════════════════════════════ */
let _activeRetryCount = 0;

async function renderActiveDeliveries() {
  const container = document.getElementById('active-requests-list');

  if (_activeRetryCount === 0 && !container.querySelector('.request-card')) {
    container.innerHTML = loadingHTML('🔥');
  }

  try {
    // PART 4: Use dedicated endpoint that always fetches from DB
    const data = await api('/api/active-deliveries');
    _activeRetryCount = 0;
    const requests = data.requests || [];

    if (!requests.length) {
      container.innerHTML = emptyStateHTML('🔥', 'No active deliveries', 'Accept a request to get started!');
      return;
    }

    container.innerHTML = requests.map(r => {
      let footerHTML = '';
      if (r.status === 'accepted') {
        footerHTML = `
          <div class="card-footer" style="gap:8px;">
            <button class="btn-reject" onclick="rejectRequest('${r._id}')">✕ Reject</button>
            <button class="btn-pickedup" onclick="markPickedUp('${r._id}')">📦 Picked Up</button>
          </div>`;
      } else if (r.status === 'picked_up') {
        footerHTML = `
          <div class="card-footer">
            <span class="status-chip status-accepted">Picked Up</span>
            <button class="btn-delivered" onclick="markDelivered('${r._id}')">DELIVERED ✓</button>
          </div>`;
      } else if (r.status === 'delivered') {
        footerHTML = `
          <div class="waiting-confirmation-banner">
            <span class="waiting-icon">⏳</span>
            <div>
              <strong>Waiting for customer confirmation</strong>
              <p>The customer needs to confirm receipt. Remember to collect ₹10 cash from them.</p>
            </div>
          </div>`;
      }

      // Show offline collection reminder for accepted and picked_up statuses
      const collectNote = (r.status === 'accepted' || r.status === 'picked_up')
        ? `<div class="offline-collect-note">💵 Please collect <strong>₹10 cash</strong> from the requester after delivering the package.</div>`
        : '';

      return `
      <div class="request-card ${r.status === 'delivered' ? 'card-delivered-state' : ''}">
        <div class="card-header">
          <span class="card-requester">${escHtml(r.requesterName)}</span>
          <span class="card-block-badge">${escHtml(r.blockName)}</span>
        </div>
        <div class="card-body">
          <div class="card-row">
            <span class="cr-icon">🍽️</span>
            <span class="cr-label">From</span>
            <span class="cr-text">${escHtml(r.restaurantName)}</span>
          </div>
          <div class="card-row">
            <span class="cr-icon">📝</span>
            <span class="cr-label">Order</span>
            <span class="cr-text">${escHtml(r.foodDetails)}</span>
          </div>
          <div class="card-row">
            <span class="cr-icon">⏱️</span>
            <span class="cr-label">Arrives in</span>
            <span class="cr-text">${escHtml(r.foodArrivalTime || 'Not specified')}</span>
          </div>
          <div class="card-row">
            <span class="cr-icon">📞</span>
            <span class="cr-label">Contact</span>
            <span class="cr-text">${escHtml(r.requesterPhone)}</span>
          </div>
        </div>
        ${collectNote}
        ${footerHTML}
      </div>`;
    }).join('');
  } catch (err) {
    _activeRetryCount++;
    if (!container.querySelector('.request-card')) {
      container.innerHTML = retryHTML('🔥', 'Refreshing deliveries…', _activeRetryCount);
    }
    console.warn('[renderActiveDeliveries] Error (attempt ' + _activeRetryCount + '):', err.message);
  }
}

// Confirm dialog helper — shows modal and returns promise resolving true/false
function showConfirm(title, msg) {
  return new Promise((resolve) => {
    document.getElementById('confirm-modal-title').textContent = title;
    document.getElementById('confirm-modal-msg').textContent = msg;
    openModal('confirm-modal');

    const yesBtn = document.getElementById('confirm-yes-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');

    const cleanup = () => {
      yesBtn.removeEventListener('click', onYes);
      cancelBtn.removeEventListener('click', onCancel);
      closeModal('confirm-modal');
    };
    const onYes = () => { cleanup(); resolve(true); };
    const onCancel = () => { cleanup(); resolve(false); };

    yesBtn.addEventListener('click', onYes);
    cancelBtn.addEventListener('click', onCancel);
  });
}

// Reject request handler
window.rejectRequest = async (requestId) => {
  const confirmed = await showConfirm('Reject Request?', 'The request will return to the available list for others to accept.');
  if (!confirmed) return;
  try {
    await api('/api/reject-request', 'POST', { requestId });
    showToast('Request rejected and returned to available list.');
    renderActiveDeliveries();
    renderAvailableRequests();
  } catch (err) {
    showToast(err.message);
  }
};

// Mark as picked up handler
window.markPickedUp = async (requestId) => {
  const confirmed = await showConfirm('Picked Up?', 'Confirm that you have picked up the food from the restaurant.');
  if (!confirmed) return;
  try {
    await api('/api/picked-up', 'POST', { requestId });
    showToast('Marked as picked up! Head to the block now.');
    renderActiveDeliveries();
  } catch (err) {
    showToast(err.message);
  }
};

// Mark as delivered handler
window.markDelivered = async (requestId) => {
  const confirmed = await showConfirm('Delivered?', 'Confirm that you have delivered the food to the requester.');
  if (!confirmed) return;
  try {
    await api('/api/mark-delivered', 'POST', { requestId });
    renderActiveDeliveries();
    showToast('Marked as delivered! Waiting for customer to confirm receipt.');
  } catch (err) {
    showToast(err.message);
  }
};

/* ══════════════════════════════════════════
   TAB 4: MY ORDERS
══════════════════════════════════════════ */
let _ordersRetryCount = 0;

async function renderMyOrders() {
  const container = document.getElementById('my-orders-list');

  if (_ordersRetryCount === 0 && !container.querySelector('.request-card')) {
    container.innerHTML = loadingHTML('📦');
  }

  try {
    const data = await api('/api/my-requests');
    _ordersRetryCount = 0;
    const requests = data.requests || [];

    if (!requests.length) {
      container.innerHTML = emptyStateHTML('📦', "You haven't placed any orders yet", 'Go to Request tab to order food!');
      return;
    }

    container.innerHTML = requests.map(r => {
      let statusChip = '';
      let actionBtn = '';
      let dpInfo = '';
      let confirmNote = '';

      if (r.status === 'pending') {
        statusChip = `<span class="status-chip status-pending">Looking for delivery</span>`;

      } else if (r.status === 'accepted') {
        statusChip = `<span class="status-chip status-accepted">Accepted</span>`;
        dpInfo = deliveryPersonHTML(r);
        // CASE 1: Enable confirm button as soon as accepted
        confirmNote = `<div class="confirm-note">📦 Note: Please click the <strong>confrim recevied</strong> button after you receive your parcel.</div>`;
        actionBtn = `<button class="btn-confirm" onclick="confirmReceived('${r._id}')">CONFIRM RECEIVED</button>`;

      } else if (r.status === 'picked_up') {
        statusChip = `<span class="status-chip status-accepted">Food Picked Up — On the way!</span>`;
        dpInfo = deliveryPersonHTML(r);
        // Still enabled — deliverer is on the way
        confirmNote = `<div class="confirm-note">📦 Note: Please click the <strong>confirm recevied</strong> button after you receive your parcel.</div>`;
        actionBtn = `<button class="btn-confirm" onclick="confirmReceived('${r._id}')">CONFIRM RECEIVED</button>`;

      } else if (r.status === 'delivered') {
        statusChip = `<span class="status-chip status-delivered">Delivered — Confirm?</span>`;
        dpInfo = deliveryPersonHTML(r);
        // Enabled — deliverer marked delivered
        confirmNote = `<div class="confirm-note">📦 Note: Please click the <strong>confirm recevied</strong> button after you receive your parcel.</div>`;
        actionBtn = `<button class="btn-confirm" onclick="confirmReceived('${r._id}')">CONFIRM RECEIVED</button>`;

      } else if (r.status === 'completed') {
        statusChip = `<span class="status-chip status-done">Completed ✓</span>`;
        if (r.delivererName) dpInfo = deliveryPersonHTML(r);
        // No button — already confirmed
      }
      // CASE 2: pending (rejected goes back to pending) — no button, no note shown

      // Show offline payment reminder for active statuses only
      const offlineNote = (r.status === 'accepted' || r.status === 'picked_up' || r.status === 'delivered')
        ? `<div class="offline-payment-note">💵 Please pay <strong>₹10</strong> to the deliverer after receiving your food.</div>`
        : '';

      return `
        <div class="request-card">
          <div class="card-header">
            <span class="card-requester">${escHtml(r.restaurantName)}</span>
            <span class="card-block-badge">${escHtml(r.blockName)}</span>
          </div>
          <div class="card-body">
            <div class="card-row">
              <span class="cr-icon">📝</span>
              <span class="cr-label">Order</span>
              <span class="cr-text">${escHtml(r.foodDetails)}</span>
            </div>
            <div class="card-row">
              <span class="cr-icon">⏱️</span>
              <span class="cr-label">Arrives in</span>
              <span class="cr-text">${escHtml(r.foodArrivalTime || 'Not specified')}</span>
            </div>
            <div class="card-row">
              <span class="cr-icon">🕐</span>
              <span class="cr-label">Placed</span>
              <span class="cr-text">${fmtDate(r.createdAt)}</span>
            </div>
            ${dpInfo}
          </div>
          ${offlineNote}
          ${confirmNote}
          <div class="card-footer">
            ${statusChip}
            ${actionBtn}
          </div>
        </div>`;
    }).join('');
  } catch (err) {
    _ordersRetryCount++;
    if (!container.querySelector('.request-card')) {
      container.innerHTML = retryHTML('📦', 'Refreshing orders…', _ordersRetryCount);
    }
    console.warn('[renderMyOrders] Error (attempt ' + _ordersRetryCount + '):', err.message);
  }
}

// Show deliverer name, phone, block number and college email
function deliveryPersonHTML(r) {
  if (!r.delivererName) return '';
  const blockLine = r.delivererBlock
    ? `<div class="dp-block">🏠 Block: ${escHtml(r.delivererBlock)}</div>`
    : '';
  const emailLine = r.delivererEmail
    ? `<div class="dp-email">✉️ ${escHtml(r.delivererEmail)}</div>`
    : '';
  return `
    <div class="delivery-person-info">
      <div class="dp-label">Delivery Person</div>
      <div class="dp-name">👤 ${escHtml(r.delivererName)}</div>
      <div class="dp-phone">📞 ${escHtml(r.delivererPhone)}</div>
      ${blockLine}
      ${emailLine}
    </div>`;
}

window.confirmReceived = async (requestId) => {
  try {
    await api('/api/confirm-delivery', 'POST', { requestId });
    showToast('✅ Delivery confirmed! Remember to pay ₹10 cash to the deliverer.');
    renderMyOrders();
    refreshProfile();
  } catch (err) {
    showToast(err.message);
  }
};

/* ══════════════════════════════════════════
   TAB 5: PAYMENTS
══════════════════════════════════════════ */
async function renderPayments() {
  const listEl = document.getElementById('transactions-list');
  listEl.innerHTML = loadingHTML('💳');

  try {
    const data = await api('/api/transactions');

    document.getElementById('total-earned').textContent = '₹' + (data.summary?.earned || 0);
    document.getElementById('total-spent').textContent = '₹' + (data.summary?.spent || 0);

    const txns = data.transactions || [];
    if (!txns.length) {
      listEl.innerHTML = emptyStateHTML('💳', 'No transactions yet', '');
      return;
    }

    listEl.innerHTML = txns.map(t => `
      <div class="txn-card">
        <div class="txn-left">
          <span class="txn-type">${escHtml(t.label)}</span>
          <span class="txn-detail">${escHtml(t.detail || '')}</span>
          <span class="txn-date">${fmtDate(t.createdAt)}</span>
        </div>
        <div class="txn-right">
          <span class="txn-amount ${t.type === 'received' ? 'credit' : 'debit'}">
            ${t.type === 'received' ? '+' : '-'}₹${t.amount}
          </span>
        </div>
      </div>
    `).join('');
  } catch (err) {
    listEl.innerHTML = retryHTML('💳', 'Refreshing transactions…', 1);
  }
}

/* ══════════════════════════════════════════
   HTML SNIPPET HELPERS
══════════════════════════════════════════ */
function loadingHTML(icon) {
  return `<div class="empty-state"><span class="empty-icon" style="animation:spin 1s linear infinite">${icon}</span><p>Loading…</p></div>`;
}
function emptyStateHTML(icon, msg, sub) {
  return `<div class="empty-state"><span class="empty-icon">${icon}</span><p>${msg}</p><small>${sub}</small></div>`;
}
// PART 3: retryHTML — shown instead of fatal "Error loading data"
// Displays a gentle retrying message with attempt count
function retryHTML(icon, msg, attempt) {
  const attemptText = attempt > 1 ? ` (attempt ${attempt})` : '';
  return `<div class="empty-state"><span class="empty-icon" style="animation:spin 1s linear infinite">${icon}</span><p>${msg}${attemptText}</p><small>Auto-retrying every 5 seconds…</small></div>`;
}
// Kept for backward compatibility — maps to retryHTML now
function errorHTML(msg) {
  return `<div class="empty-state"><span class="empty-icon">⚠️</span><p>Error loading data</p><small>${escHtml(msg)}</small></div>`;
}

/* ══════════════════════════════════════════
   UTILS
══════════════════════════════════════════ */
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}



/* ══════════════════════════════════════════
   NEW REQUEST ALERT SYSTEM
   In-app banner + browser push notification
   Shown to all users except the requester
══════════════════════════════════════════ */

let _alertTimer = null;

/* ══════════════════════════════════════════
   SERVICE WORKER + WEB PUSH NOTIFICATIONS
   Works even when website is closed
══════════════════════════════════════════ */

// Helper — convert VAPID public key from base64url to Uint8Array
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// Register service worker as early as possible
// Must be active before subscription can happen
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js')
      .then(reg => console.log('[SW] Registered. Scope:', reg.scope))
      .catch(err => console.error('[SW] Failed:', err.message));
  });
}

// Subscribe to push notifications
// Called ONLY from user button click — guarantees browser allows it
async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    showToast('❌ Push notifications not supported in this browser.');
    return;
  }
  if (!('Notification' in window)) {
    showToast('❌ Notifications not supported in this browser.');
    return;
  }

  // Check if already denied
  if (Notification.permission === 'denied') {
    showToast('❌ Notifications blocked. Please allow in browser settings.');
    updateNotifBtn();
    return;
  }

  try {
    // Wait for SW to be fully active
    const reg = await navigator.serviceWorker.ready;

    // Request permission — this MUST be from user click to work on mobile
    if (Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Notifications permission not granted.');
        updateNotifBtn();
        return;
      }
    }

    // Check if already subscribed
    let subscription = await reg.pushManager.getSubscription();

    if (!subscription) {
      // Get VAPID key from backend — use api() helper so auth token is included
      let keyData;
      try {
        keyData = await api('/api/push/vapid-public-key', 'GET');
      } catch (err) {
        console.error('[Push] VAPID key fetch failed:', err.message);
        showToast('❌ Could not reach push service: ' + err.message);
        return;
      }
      console.log('[Push] VAPID key response:', keyData);
      if (!keyData.success || !keyData.publicKey) {
        showToast('❌ VAPID keys not set in Render environment. Add VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.');
        return;
      }

      // Create new subscription
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });
    }

    // Save to backend
    await api('/api/push/subscribe', 'POST', { subscription: subscription.toJSON() });
    showToast('🔔 Notifications enabled! You will be alerted even when site is closed.');
    updateNotifBtn();

  } catch (err) {
    console.error('[Push] Subscribe error:', err.message);
    showToast('❌ Could not enable notifications: ' + err.message);
  }
}

// Unsubscribe from push notifications
async function unsubscribeFromPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.getSubscription();
    if (subscription) {
      await subscription.unsubscribe();
      await api('/api/push/unsubscribe', 'DELETE', { endpoint: subscription.endpoint });
    }
    showToast('🔕 Notifications disabled.');
    updateNotifBtn();
  } catch (err) {
    console.error('[Push] Unsubscribe error:', err.message);
  }
}

// Update the notification button label in profile modal
async function updateNotifBtn() {
  const btn = document.getElementById('enable-notif-btn');
  const label = document.getElementById('notif-btn-label');
  const row = document.getElementById('notif-setting-row');
  if (!btn || !label) return;

  // Hide button if not supported
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (row) row.style.display = 'none';
    return;
  }

  if (Notification.permission === 'denied') {
    label.textContent = 'Blocked';
    btn.style.background = 'rgba(255,92,92,0.3)';
    btn.style.color = '#ff5c5c';
    return;
  }

  // Check if subscribed
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
      label.textContent = 'Enabled ✓';
      btn.style.background = 'rgba(61,214,140,0.3)';
      btn.style.color = '#3dd68c';
    } else {
      label.textContent = 'Enable';
      btn.style.background = '';
      btn.style.color = '';
    }
  } catch (e) {
    label.textContent = 'Enable';
  }
}

// Wire up notification button click
document.getElementById('enable-notif-btn').addEventListener('click', async () => {
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  if (!reg) { subscribeToPush(); return; }
  const sub = await reg.pushManager.getSubscription().catch(() => null);
  const isEnabled = sub && Notification.permission === 'granted';
  if (isEnabled) {
    unsubscribeFromPush();
  } else {
    subscribeToPush();
  }
});

// Silent re-save subscription on visibility change
// In case subscription was lost from MongoDB
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && _token && _user) {
    if ('serviceWorker' in navigator && Notification.permission === 'granted') {
      navigator.serviceWorker.ready.then(async reg => {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          api('/api/push/subscribe', 'POST', { subscription: sub.toJSON() }).catch(() => { });
        }
      }).catch(() => { });
    }
  }
});

// Dummy function kept for compatibility — actual subscription now via button
function requestNotificationPermission() {
  updateNotifBtn();
}

// Show notification prompt banner
// Banner is already in HTML — just show/hide it
function showNotifPromptBanner() {
  console.log('[Notif Banner] showNotifPromptBanner called');

  const banner = document.getElementById('notif-prompt-banner');
  console.log('[Notif Banner] banner element found:', !!banner);
  if (!banner) return;

  console.log('[Notif Banner] Notification supported:', 'Notification' in window);
  console.log('[Notif Banner] Permission:', ('Notification' in window) ? Notification.permission : 'N/A');
  console.log('[Notif Banner] perm_dismissed:', localStorage.getItem('g2b_notif_perm_dismissed'));

  if (!('Notification' in window)) { console.log('[Notif Banner] STOP: not supported'); return; }
  if (Notification.permission === 'granted') { console.log('[Notif Banner] STOP: already granted'); return; }
  if (Notification.permission === 'denied') { console.log('[Notif Banner] STOP: denied'); return; }
  if (localStorage.getItem('g2b_notif_perm_dismissed')) { console.log('[Notif Banner] STOP: perm dismissed'); return; }

  console.log('[Notif Banner] Showing banner now');
  banner.classList.remove('hidden');
  console.log('[Notif Banner] Banner classes after show:', banner.className);
}

// Wire up notification banner buttons — called once on page load
(function initNotifBanner() {
  const allowBtn = document.getElementById('npb-allow-btn');
  const dismissBtn = document.getElementById('npb-dismiss-btn');
  if (!allowBtn || !dismissBtn) return;

  allowBtn.addEventListener('click', async () => {
    document.getElementById('notif-prompt-banner').classList.add('hidden');
    await subscribeToPush();
    updateNotifBtn();
  });

  dismissBtn.addEventListener('click', () => {
    document.getElementById('notif-prompt-banner').classList.add('hidden');
    const count = parseInt(localStorage.getItem('g2b_notif_dismiss_count') || '0') + 1;
    localStorage.setItem('g2b_notif_dismiss_count', count);
    if (count >= 2) {
      localStorage.setItem('g2b_notif_perm_dismissed', '1');
    }
  });
})();

// Show browser push notification
function sendPushNotification(title, body) {
  if (!('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const notif = new Notification(title, {
      body,
      tag: 'g2b-new-request',
      requireInteraction: false,
    });
    setTimeout(() => notif.close(), 6000);
    notif.onclick = () => {
      window.focus();
      notif.close();
      switchToAvailableTab();
    };
  } catch (e) { /* silent fail */ }
}

// Switch to Available tab helper
function switchToAvailableTab() {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
  const btn = document.querySelector('[data-tab="available"]');
  if (btn) {
    btn.classList.add('active');
    document.getElementById('tab-available').classList.add('active');
    renderAvailableRequests();
  }
}

// Show the in-app alert banner
function showNewRequestAlert(blockName) {
  // Browser push
  sendPushNotification(
    '⚡ New Delivery Request!',
    'Delivery needed to ' + blockName + ' — Earn ₹10!'
  );

  // Create banner if it doesn't exist yet
  let banner = document.getElementById('new-request-alert');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'new-request-alert';
    banner.className = 'new-request-alert';
    banner.style.cssText = 'display:none;';
    banner.innerHTML =
      '<div class="nra-left">' +
      '<span class="nra-icon">🔔</span>' +
      '<div class="nra-text">' +
      '<span class="nra-title">New Delivery Request!</span>' +
      '<span class="nra-sub" id="nra-sub-text">Tap to view</span>' +
      '</div>' +
      '</div>' +
      '<div class="nra-right">' +
      '<button class="nra-view-btn" id="nra-view-btn">View →</button>' +
      '<button class="nra-close-btn" id="nra-close-btn">✕</button>' +
      '</div>';
    document.body.appendChild(banner);

    document.getElementById('nra-view-btn').addEventListener('click', function () {
      dismissAlert();
      switchToAvailableTab();
    });
    document.getElementById('nra-close-btn').addEventListener('click', dismissAlert);
  }

  // Update sub text
  var subEl = document.getElementById('nra-sub-text');
  if (subEl) subEl.textContent = 'Delivery to ' + blockName + ' — Earn ₹10!';

  // Show it — use inline style only, never .hidden class
  banner.style.display = 'flex';
  banner.style.opacity = '0';
  banner.style.transform = 'translateX(-50%) translateY(-20px)';
  banner.style.pointerEvents = 'none';

  // Force reflow then animate
  void banner.offsetHeight;

  banner.style.transition = 'opacity 0.35s ease, transform 0.35s cubic-bezier(0.16,1,0.3,1)';
  banner.style.opacity = '1';
  banner.style.transform = 'translateX(-50%) translateY(0)';
  banner.style.pointerEvents = 'all';

  // Auto-dismiss after 7 seconds
  clearTimeout(_alertTimer);
  _alertTimer = setTimeout(dismissAlert, 7000);
}

// Dismiss the banner
function dismissAlert() {
  var banner = document.getElementById('new-request-alert');
  if (!banner) return;
  clearTimeout(_alertTimer);
  banner.style.opacity = '0';
  banner.style.transform = 'translateX(-50%) translateY(-14px)';
  banner.style.pointerEvents = 'none';
  setTimeout(function () {
    banner.style.display = 'none';
  }, 400);
}

/* ══════════════════════════════════════════
   INIT
══════════════════════════════════════════ */
(function init() {
  // Apply saved theme
  applyTheme(localStorage.getItem('g2b_theme') || 'dark');

  // If already logged in (token in localStorage), skip OTP and show app directly
  if (_token && _user) {
    showApp();
  } else {
    showAuthPage('login');
  }
})();