import { apiRequest, setStoredToken } from './api.js?v=20261226';
import { esc, showToast, openLimitationsModal } from './ui.js?v=20261226';
import { getLimits, loadLimitationsConfig } from '../../config/limitations.js?v=20261226';
import { renderAdminPortal } from './admin.js?v=20261226d';
import { renderUserPortal } from './user.js?v=20261226c';

const appRoot = document.getElementById('app-root');
const navAuthSlot = document.getElementById('nav-auth-slot');

let currentUser = null;

async function refreshSession() {
  try {
    const res = await apiRequest('/auth/me');
    currentUser = res.user || null;
  } catch {
    currentUser = null;
  }
  renderNavState();
}

function renderNavState() {
  const hash = location.hash.replace(/^#/, '') || '/';
  document.querySelectorAll('#primary-nav .nav-link').forEach((link) => {
    const key = link.dataset.nav;
    const isActive = (key === 'home' && (hash === '/' || hash === ''))
      || (key === 'user-login' && (hash.startsWith('/user-login') || hash.startsWith('/user')))
      || (key === 'admin-login' && (hash.startsWith('/admin-login') || hash.startsWith('/admin')));
    link.classList.toggle('active', isActive);
  });

  if (currentUser) {
    navAuthSlot.classList.remove('hidden');
    navAuthSlot.classList.add('flex');
    const portalHref = currentUser.role === 'admin' ? '#/admin' : '#/user';
    const portalLabel = currentUser.role === 'admin' ? 'Admin Portal' : 'User Portal';
    navAuthSlot.innerHTML = `
      <a href="${portalHref}" class="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-50 text-brand-700 border border-brand-200 text-xs font-semibold hover:bg-brand-100 transition">
        ${esc(portalLabel)}
      </a>
      <button type="button" id="btn-global-logout" class="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100 transition">
        Sign Out
      </button>
    `;
    navAuthSlot.querySelector('#btn-global-logout').addEventListener('click', async () => {
      try { await apiRequest('/auth/logout', { method: 'POST' }); } catch {}
      setStoredToken('');
      currentUser = null;
      renderNavState();
      showToast('Signed out securely.', 'info');
      navigate('/');
    });
  } else {
    navAuthSlot.classList.add('hidden');
    navAuthSlot.classList.remove('flex');
    navAuthSlot.innerHTML = '';
  }
}

function navigate(path) {
  const target = `#${path.startsWith('/') ? path : '/' + path}`;
  if (location.hash === target) route();
  else location.hash = target;
}

function renderHome() {
  appRoot.innerHTML = `
    <!-- Hero Section -->
    <section class="relative overflow-hidden bg-gradient-to-b from-white via-slate-50 to-slate-100/70 border-b border-slate-200/80">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 lg:py-20">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div class="lg:col-span-7 space-y-6">
            <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-50 border border-brand-100 text-xs font-semibold text-brand-700">
              <span class="w-2 h-2 rounded-full bg-brand-600"></span>
              Visual IT Solutions Pvt Ltd • Hyderabad • visualit.in
            </div>

            <h1 class="font-display font-extrabold text-4xl sm:text-5xl tracking-tight text-navy-900 leading-[1.12]">
              Precision IT Staffing &amp; <span class="text-brand-600">6-Perspective AI</span> Resume Intelligence
            </h1>

            <p class="text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
              <strong>TalentLens AI</strong> (<span class="font-mono text-sm text-navy-900">refrly.com</span>) powers Visual IT Solutions Pvt Ltd's end-to-end technical recruitment engine — uniting grounded multi-stakeholder LLM screening, skill-gap calibration, and instant privacy-redacted client submissions.
            </p>

            <div class="flex flex-wrap items-center gap-3.5 pt-1">
              <a href="#/user-login" class="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-brand-600 text-white font-semibold text-sm hover:bg-brand-700 shadow-md shadow-brand-600/20 transition">
                <span>User Login</span>
                <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6"/></svg>
              </a>
              <a href="#/admin-login" class="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-navy-900 text-white font-semibold text-sm hover:bg-navy-800 shadow-md transition">
                <span>Admin Login</span>
                <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
              </a>
            </div>

            <div class="grid grid-cols-3 gap-4 pt-4 max-w-lg text-xs">
              <div class="border-l-2 border-brand-600 pl-3">
                <div class="font-display font-bold text-base text-navy-900">6 Personas</div>
                <div class="text-slate-500">Hiring panel calibration</div>
              </div>
              <div class="border-l-2 border-emerald-500 pl-3">
                <div class="font-display font-bold text-base text-navy-900">Zero-Leak PII</div>
                <div class="text-slate-500">Selective blind redaction</div>
              </div>
              <div class="border-l-2 border-indigo-500 pl-3">
                <div class="font-display font-bold text-base text-navy-900">Multi-LLM</div>
                <div class="text-slate-500">Gemini, OpenAI &amp; custom</div>
              </div>
            </div>
          </div>

          <!-- Right Executive Preview Card -->
          <div class="lg:col-span-5">
            <div class="bg-white rounded-3xl border border-slate-200 shadow-xl p-6 space-y-5">
              <div class="flex items-center justify-between border-b border-slate-100 pb-4">
                <img src="/assets/images/visual-it-logo.svg" alt="Visual IT Solutions Pvt Ltd" class="h-10 w-auto" />
                <span class="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">Enterprise Ready</span>
              </div>
              <div class="space-y-3 text-xs">
                <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">6-Perspective Evaluation Calibration</div>
                ${[
                  ['Recruiter / Talent Acquisition Partner', 'Trajectory, compensation & retention fit'],
                  ['Hiring Manager (Technical / Functional Lead)', 'Core stack depth & day-1 ownership'],
                  ['Peer / Panel Interviewers', 'Architecture, testing & hands-on rigor'],
                  ['Shadow / Observer', 'Objectivity audit & blind-spot signals'],
                  ['Executive Sponsor (CTO / VP / CEO)', 'Strategic ROI & client-delivery maturity'],
                  ['Bar Raiser / Calibration Representative', 'Hiring bar alignment & growth slope'],
                ].map(([title, sub]) => `
                  <div class="flex items-start gap-2.5 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                    <span class="w-2 h-2 rounded-full bg-brand-600 mt-1.5 shrink-0"></span>
                    <div>
                      <div class="font-semibold text-navy-900">${title}</div>
                      <div class="text-slate-500">${sub}</div>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Visual IT Solutions Recruitment & Staffing Workflow -->
    <section class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
      <div class="max-w-3xl mb-10">
        <span class="text-xs font-bold uppercase tracking-wider text-brand-600">Visual IT Solutions Pvt Ltd • Hyderabad</span>
        <h2 class="font-display font-extrabold text-2xl sm:text-3xl text-navy-900 mt-1">End-to-End IT Recruitment, Consulting &amp; Staffing Workflow</h2>
        <p class="text-sm text-slate-600 mt-2">From enterprise software engineering and cloud modernization to AI/ML and RPA consulting, our delivery lifecycle aligns vetted talent with business outcomes.</p>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        ${[
          ['01', 'Talent Sourcing', 'Targeted sourcing across Full-Stack, Cloud, Data Engineering, Enterprise ERP, AI/ML, and RPA networks across India & global hubs.'],
          ['02', 'Technical & Soft-Skills Vetting', 'Structured multi-perspective evaluation balancing architecture depth, hands-on delivery, communication clarity, and hiring bar calibration.'],
          ['03', 'Contract & Full-Time IT Staffing', 'Flexible engagement models including staff augmentation, contract-to-hire (C2H), dedicated offshore pods, and direct permanent placement.'],
          ['04', 'AI/ML & Consulting Alignment', 'Matching domain-aligned engineers and automation specialists to enterprise modernization, MLOps, and RPA transformation roadmaps.'],
          ['05', 'Client Delivery & Branded Dossiers', 'One-click privacy redaction (surname, phone, email, LinkedIn) and Visual IT Solutions branded resume packaging for rapid client shortlisting.'],
        ].map(([num, title, desc]) => `
          <div class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md hover:border-brand-200 transition flex flex-col">
            <span class="font-mono text-xs font-bold text-brand-600 bg-brand-50 border border-brand-100 px-2.5 py-1 rounded-lg w-fit">${num}</span>
            <h3 class="font-display font-bold text-sm text-navy-900 mt-3.5">${title}</h3>
            <p class="text-xs text-slate-600 leading-relaxed mt-2 flex-1">${desc}</p>
          </div>
        `).join('')}
      </div>
    </section>

    <!-- Portal Access Cards -->
    <section class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-16">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div class="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between gap-4">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-brand-600">Recruiter &amp; Delivery Team</span>
            <h3 class="font-display font-bold text-xl text-navy-900 mt-1">User Portal</h3>
            <p class="text-sm text-slate-600 mt-1.5">Upload a JD and batch resumes for live 6-perspective LLM evaluation, gap-closing plans, and batch Resume Edit with PII redaction + Visual IT logo stamping.</p>
          </div>
          <div>
            <a href="#/user-login" class="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 transition">Sign in to User Portal →</a>
          </div>
        </div>
        <div class="bg-navy-900 text-white rounded-2xl p-6 shadow-sm flex flex-col justify-between gap-4">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-sky-400">Operations &amp; Governance</span>
            <h3 class="font-display font-bold text-xl mt-1">Admin Portal</h3>
            <p class="text-sm text-slate-300 mt-1.5">Track KPI metrics, manage recruiter accounts, configure encrypted Gemini/OpenAI/custom LLM keys, and audit all uploaded JDs, resumes, and full AI insights.</p>
          </div>
          <div>
            <a href="#/admin-login" class="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-navy-900 text-xs font-semibold hover:bg-slate-100 transition">Sign in to Admin Portal →</a>
          </div>
        </div>
      </div>
    </section>

    <footer class="mt-auto border-t border-slate-200 bg-white">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
        <div><strong class="text-navy-900">TalentLens AI</strong> • Built for <strong class="text-slate-700">Visual IT Solutions Pvt Ltd</strong> (Hyderabad, India)</div>
        <div class="flex items-center gap-4">
          <a href="https://refrly.com" target="_blank" rel="noopener" class="hover:text-brand-600">refrly.com</a>
          <a href="https://visualit.in" target="_blank" rel="noopener" class="hover:text-brand-600">visualit.in</a>
        </div>
      </div>
    </footer>
  `;
}

function renderLogin(portal) {
  const isAdmin = portal === 'admin';
  appRoot.innerHTML = `
    <div class="flex-1 flex items-center justify-center px-4 py-12">
      <div class="w-full max-w-md bg-white rounded-3xl border border-slate-200 shadow-xl p-7 sm:p-8 space-y-6">
        <div class="text-center space-y-2">
          <div class="w-12 h-12 rounded-2xl ${isAdmin ? 'bg-navy-900 text-sky-400' : 'bg-brand-600 text-white'} mx-auto flex items-center justify-center shadow-sm">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              ${isAdmin
                ? '<path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>'
                : '<path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>'}
            </svg>
          </div>
          <h1 class="font-display font-extrabold text-2xl text-navy-900">${isAdmin ? 'Admin Portal Login' : 'User Portal Login'}</h1>
          <p class="text-xs text-slate-500">
            ${isAdmin ? 'Restricted to Visual IT Solutions Administrators.' : 'Sign in to access Resume Screening & Resume Edit.'}
          </p>
        </div>

        <div id="login-error" class="hidden rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 font-medium"></div>

        <form id="login-form" class="space-y-4">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Email Address</label>
            <input name="email" type="email" required autocomplete="email" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="${isAdmin ? 'admin@refrly.com' : 'recruiter@refrly.com'}" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Password</label>
            <input name="password" type="password" required autocomplete="current-password" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="Enter your password" />
          </div>
          <button type="submit" id="btn-login-submit" class="w-full py-3 rounded-xl ${isAdmin ? 'bg-navy-900 hover:bg-navy-800' : 'bg-brand-600 hover:bg-brand-700'} text-white text-sm font-semibold shadow-sm transition">
            Sign In to ${isAdmin ? 'Admin Console' : 'User Portal'}
          </button>
        </form>

        <div class="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-[11px] text-slate-600 space-y-1">
          <div class="font-semibold text-slate-700">Account &amp; Platform Notice</div>
          <p>Password resets are Admin-managed in <strong>User Control</strong> (no self-service SMTP reset or 2FA). Screening enforces hard batch/format caps for ResellerClub shared hosting.</p>
          <button type="button" id="btn-login-limitations" class="text-brand-600 font-semibold hover:underline">View Known Limitations →</button>
        </div>

        <div class="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <a href="#/" class="hover:text-navy-900">← Back to Home</a>
          <a href="#/${isAdmin ? 'user-login' : 'admin-login'}" class="font-semibold text-brand-600 hover:underline">
            Switch to ${isAdmin ? 'User Login' : 'Admin Login'}
          </a>
        </div>
      </div>
    </div>
  `;

  appRoot.querySelector('#btn-login-limitations')?.addEventListener('click', () => openLimitationsModal(getLimits()));

  appRoot.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = appRoot.querySelector('#login-error');
    const btn = appRoot.querySelector('#btn-login-submit');
    errEl.classList.add('hidden');
    const fd = new FormData(e.target);

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner mr-2"></span>Signing in...`;
    try {
      const res = await apiRequest('/auth/login', {
        method: 'POST',
        body: { email: fd.get('email'), password: fd.get('password'), portal },
      });
      setStoredToken(res.token || '');
      currentUser = res.user;
      renderNavState();
      showToast(`Welcome back, ${currentUser.full_name}!`, 'success');
      navigate(isAdmin ? '/admin' : '/user');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = `Sign In to ${isAdmin ? 'Admin Console' : 'User Portal'}`;
    }
  });
}

async function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const clean = raw.split('?')[0];
  renderNavState();

  if (clean === '/' || clean === '') {
    renderHome();
    return;
  }
  if (clean === '/user-login') {
    if (currentUser) { navigate('/user'); return; }
    renderLogin('user');
    return;
  }
  if (clean === '/admin-login') {
    if (currentUser && currentUser.role === 'admin') { navigate('/admin'); return; }
    renderLogin('admin');
    return;
  }
  if (clean.startsWith('/admin')) {
    if (!currentUser) { showToast('Please sign in with an Administrator account.', 'warning'); navigate('/admin-login'); return; }
    if (currentUser.role !== 'admin') { showToast('Administrator privileges required.', 'error'); navigate('/user'); return; }
    const sub = clean.split('/')[2] || 'dashboard';
    renderAdminPortal(appRoot, currentUser, sub);
    return;
  }
  if (clean.startsWith('/user')) {
    if (!currentUser) { showToast('Please sign in to access the User Portal.', 'warning'); navigate('/user-login'); return; }
    const sub = clean.split('/')[2] || 'screening';
    renderUserPortal(appRoot, currentUser, sub);
    return;
  }
  renderHome();
}

window.addEventListener('hashchange', route);

(async function init() {
  await Promise.all([refreshSession(), loadLimitationsConfig()]);
  route();
})();
