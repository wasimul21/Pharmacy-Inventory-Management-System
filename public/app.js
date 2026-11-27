/* ============ PharmaCare - Frontend ============ */
const $ = s => document.querySelector(s);
let token = localStorage.getItem('token');
let user = JSON.parse(localStorage.getItem('user') || 'null');
let cart = [];                                   // POS cart
let posCustomer = null, posPaid = null, posDoctor = '', posRx = null;   // POS checkout state

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '৳ ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function toast(msg, isErr) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.className = '', 3400);
}

async function api(url, opts = {}) {
  const res = await fetch('/api' + url, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { logout(); throw new Error('Session expired. Please login again.'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

/* ---------- Modals (2 layers) ---------- */
function openModal(html, wide, layer) {
  $(layer === 2 ? '#modal-root2' : '#modal-root').innerHTML = `<div class="backdrop"><div class="modal${wide ? ' wide' : ''}">${html}</div></div>`;
}
function closeModal(layer) { $(layer === 2 ? '#modal-root2' : '#modal-root').innerHTML = ''; }

/* ---------- Auth ---------- */
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const d = await api('/login', { method: 'POST', body: { username: $('#login-username').value, password: $('#login-password').value } });
    token = d.token; user = d.user;
    localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(user));
    startApp();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout-btn').addEventListener('click', logout);
function logout() {
  token = null; user = null; cart = []; resetCheckout();
  localStorage.removeItem('token'); localStorage.removeItem('user');
  closeModal(); closeModal(2);
  $('#app').classList.add('hidden'); $('#login-screen').classList.remove('hidden');
  $('#login-password').value = '';
}

const PAGES = {
  dashboard: ['📊 Dashboard', () => pageDashboard()],
  medicines: ['💊 Medicines', () => pageMedicines()],
  pos: ['🛒 New Sale (POS)', () => pagePOS()],
  customers: ['👥 Customers & Due', () => pageCustomers()],
  returns: ['↩️ Sales Return', () => pageReturns()],
  prescriptions: ['📄 Prescriptions', () => pagePrescriptions()],
  reports: ['📈 Sales Report', () => pageReports(), true]
};
function startApp() {
  $('#login-screen').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#user-name').textContent = user.name;
  $('#user-role').textContent = user.role;
  $('#nav').innerHTML = Object.entries(PAGES).filter(([, p]) => !p[2] || user.role === 'admin')
    .map(([id, p]) => `<a data-page="${id}">${p[0]}</a>`).join('');
  $('#nav').onclick = e => { const a = e.target.closest('a'); if (a) go(a.dataset.page); };
  go('dashboard');
}
function go(page) {
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  PAGES[page][1]();
}

/* ---------- Helpers ---------- */
function daysLeft(dateStr) {
  return Math.round((new Date(dateStr + 'T00:00:00') - new Date(todayStr() + 'T00:00:00')) / 86400000);
}
function statusOf(m) {
  if (m.expired) return { cls: 'row-expired', tag: '<span class="tag red">Expired</span>' };
  if (m.expiring_soon) return { cls: 'row-expiring', tag: `<span class="tag red">Expires in ${daysLeft(m.expiry_date)}d</span>` };
  if (m.quantity === 0) return { cls: 'row-low', tag: '<span class="tag gray">Out of stock</span>' };
  if (m.low_stock) return { cls: 'row-low', tag: '<span class="tag warn">Low stock</span>' };
  return { cls: '', tag: '<span class="tag ok">OK</span>' };
}
const rxTag = m => m.rx_required ? '<span class="tag rx" title="Prescription required">Rx</span>' : '';
const rackTag = m => `<span class="rack">${esc(m.rack_location) || '—'}</span>`;
const dueText = b => b > 0.005 ? `<span class="due-pos">${money(b)}</span>` : '<span class="due-zero">No due</span>';

function fileToDataUrl(file, maxDim = 1400, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Could not read this image file'));
    img.src = url;
  });
}

async function viewPrescription(saleId) {
  try {
    const res = await fetch(`/api/sales/${saleId}/prescription`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error('Prescription not found');
    const url = URL.createObjectURL(await res.blob());
    openModal(`<h3>Prescription image</h3><img src="${url}" style="max-width:100%;border-radius:8px;border:1px solid var(--line)">
      <div class="modal-actions"><button class="btn" id="px-close">Close</button></div>`, true, 2);
    $('#px-close').onclick = () => closeModal(2);
  } catch (e) { toast(e.message, true); }
}

/* ---------- Dashboard ---------- */
async function pageDashboard() {
  $('#content').innerHTML = '<p class="muted">Loading…</p>';
  try {
    const d = await api('/dashboard');
    const miniTable = (rows, empty, showDays) => rows.length ? `
      <div class="table-wrap"><table><thead><tr><th>Medicine</th><th>Batch</th><th>${showDays ? 'Expiry' : 'Stock'}</th></tr></thead><tbody>
      ${rows.map(m => `<tr><td>${esc(m.brand_name)}<br><small class="muted">${esc(m.generic_name)}</small></td><td>${esc(m.batch_no)}</td>
        <td>${showDays ? `${esc(m.expiry_date)} <small>(${daysLeft(m.expiry_date) < 0 ? 'expired' : daysLeft(m.expiry_date) + ' days left'})</small>` : `<b style="color:var(--danger)">${m.quantity} pcs</b>`}</td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty">${empty}</div>`;

    $('#content').innerHTML = `
      <div class="page-head"><h2>Dashboard</h2><span class="muted">Welcome, ${esc(user.name)} · ${new Date().toDateString()}</span></div>
      ${d.low_stock_count ? `<div class="alert warn">⚠ Warning: ${d.low_stock_count} medicine(s) are running low (below ${d.low_stock_limit} pcs). Please restock soon.</div>` : ''}
      ${d.expired_count ? `<div class="alert red">⛔ ${d.expired_count} medicine batch(es) have expired and are blocked from sale.</div>` : ''}
      <div class="cards">
        <div class="stat"><div class="label">Today's Total Sales</div><div class="value">${money(d.today_sales)}</div><div class="sub">${d.today_invoices} invoice(s)${d.today_returns ? ` · returns ${money(d.today_returns)}` : ''}</div></div>
        <div class="stat blue"><div class="label">Total Medicines</div><div class="value">${d.total_medicines}</div><div class="sub">batches in inventory</div></div>
        <div class="stat warn"><div class="label">Low Stock</div><div class="value">${d.low_stock_count}</div><div class="sub">below ${d.low_stock_limit} pcs</div></div>
        <div class="stat red"><div class="label">Expired</div><div class="value">${d.expired_count}</div><div class="sub">${d.expiring.length} more expiring in ${d.expiry_alert_days} days</div></div>
      </div>
      <div class="grid2">
        <div class="panel"><h3>⚠ Low Stock Medicines</h3>${miniTable(d.low_stock, 'All medicines are well stocked 👍', false)}</div>
        <div class="panel"><h3>⛔ Expired &amp; Expiring Soon</h3>${miniTable([...d.expired, ...d.expiring], 'No expiry problems 👍', true)}</div>
      </div>
      <div class="panel"><h3>👥 Customer Due — Total ${money(d.total_due)} <small class="muted">(${d.due_customers} customer${d.due_customers === 1 ? '' : 's'})</small></h3>
        ${d.top_due.length ? `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Phone</th><th class="num">Due</th></tr></thead><tbody>
        ${d.top_due.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td class="num due-pos">${money(c.balance)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No pending dues 👍</div>'}
      </div>`;
  } catch (e) { toast(e.message, true); }
}

/* ---------- Medicines (CRUD) ---------- */
async function pageMedicines() {
  const isAdmin = user.role === 'admin';
  $('#content').innerHTML = `
    <div class="page-head"><h2>Medicine Inventory</h2>
      ${isAdmin ? '<button class="btn primary" id="add-med">+ Add Medicine</button>' : ''}</div>
    <div class="panel">
      <div class="toolbar">
        <input id="med-q" placeholder="Search by brand, generic, batch, rack…">
        <select id="med-filter">
          <option value="">All</option><option value="low">Low stock</option>
          <option value="expiring">Expiring (30 days)</option><option value="expired">Expired</option><option value="rx">Prescription (Rx) only</option>
        </select>
      </div>
      <div class="table-wrap" id="med-table"></div>
    </div>`;
  let all = [];
  const render = () => {
    const f = $('#med-filter').value;
    const rows = all.filter(m => !f || (f === 'low' && m.low_stock) || (f === 'expiring' && m.expiring_soon) || (f === 'expired' && m.expired) || (f === 'rx' && m.rx_required));
    $('#med-table').innerHTML = rows.length ? `<table><thead><tr><th>#</th><th>Brand</th><th>Generic</th><th>Type</th><th>Rack / Shelf</th><th>Batch</th><th>Expiry</th>
      <th class="num">Qty</th><th class="num">Buy</th><th class="num">Sell</th><th>Status</th>${isAdmin ? '<th>Action</th>' : ''}</tr></thead><tbody>
      ${rows.map((m, i) => { const s = statusOf(m); return `<tr class="${s.cls}">
        <td>${i + 1}</td><td><b>${esc(m.brand_name)}</b>${rxTag(m)}</td><td>${esc(m.generic_name)}</td><td>${esc(m.category)}</td><td>${rackTag(m)}</td><td>${esc(m.batch_no)}</td>
        <td>${esc(m.expiry_date)}</td><td class="num">${m.quantity}</td><td class="num">${m.purchase_price.toFixed(2)}</td><td class="num">${m.sell_price.toFixed(2)}</td>
        <td>${s.tag}</td>
        ${isAdmin ? `<td><button class="btn sm" data-edit="${m.id}">Edit</button> <button class="btn sm danger" data-del="${m.id}">Delete</button></td>` : ''}</tr>`; }).join('')}
      </tbody></table>` : '<div class="empty">No medicines found</div>';
  };
  const load = async () => { try { all = await api('/medicines?q=' + encodeURIComponent($('#med-q').value)); render(); } catch (e) { toast(e.message, true); } };
  $('#med-q').addEventListener('input', debounce(load));
  $('#med-filter').addEventListener('change', render);
  if (isAdmin) {
    $('#add-med').onclick = () => medicineForm(null, load);
    $('#med-table').onclick = async e => {
      const ed = e.target.dataset.edit, del = e.target.dataset.del;
      if (ed) medicineForm(all.find(m => m.id == ed), load);
      if (del) {
        const m = all.find(x => x.id == del);
        if (!confirm(`Delete "${m.brand_name}" (batch ${m.batch_no})? This cannot be undone.`)) return;
        try { await api('/medicines/' + del, { method: 'DELETE' }); toast('Medicine deleted'); load(); } catch (er) { toast(er.message, true); }
      }
    };
  }
  load();
}

function medicineForm(m, onSaved) {
  m = m || { brand_name: '', generic_name: '', category: 'Tablet', batch_no: '', expiry_date: '', quantity: 0, purchase_price: 0, sell_price: 0, rack_location: '', rx_required: false };
  openModal(`<h3>${m.id ? 'Edit' : 'Add'} Medicine</h3>
    <form id="med-form" class="form-grid">
      <div><label>Brand Name *</label><input name="brand_name" value="${esc(m.brand_name)}" required></div>
      <div><label>Generic Name *</label><input name="generic_name" value="${esc(m.generic_name)}" required></div>
      <div><label>Type</label><select name="category">${['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Sachet', 'Ointment', 'Drops', 'Other'].map(c => `<option ${c === m.category ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div><label>Rack / Shelf Location</label><input name="rack_location" placeholder="e.g. Rack-A / Shelf-3" value="${esc(m.rack_location)}"></div>
      <div><label>Batch No</label><input name="batch_no" value="${esc(m.batch_no)}"></div>
      <div><label>Expiry Date *</label><input type="date" name="expiry_date" value="${esc(m.expiry_date)}" required></div>
      <div><label>Quantity *</label><input type="number" min="0" step="1" name="quantity" value="${m.quantity}" required></div>
      <div><label>Purchase Price (per pc) *</label><input type="number" min="0" step="0.01" name="purchase_price" value="${m.purchase_price}" required></div>
      <div><label>Sell Price (per pc) *</label><input type="number" min="0" step="0.01" name="sell_price" value="${m.sell_price}" required></div>
      <div class="full"><label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" name="rx_required" style="width:auto" ${m.rx_required ? 'checked' : ''}>
        Prescription required (antibiotic / controlled / sleeping pill)</label></div>
      <div class="full error" id="form-err"></div>
      <div class="full modal-actions"><button type="button" class="btn" id="cancel">Cancel</button><button class="btn primary">Save</button></div>
    </form>`);
  $('#cancel').onclick = () => closeModal();
  $('#med-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target), body = Object.fromEntries(fd);
    body.rx_required = fd.has('rx_required');
    try {
      await api(m.id ? '/medicines/' + m.id : '/medicines', { method: m.id ? 'PUT' : 'POST', body });
      closeModal(); toast(m.id ? 'Medicine updated' : 'Medicine added'); onSaved();
    } catch (err) { $('#form-err').textContent = err.message; }
  };
}

/* ---------- POS / Billing ---------- */
function resetCheckout() { posCustomer = null; posPaid = null; posDoctor = ''; posRx = null; }

function pagePOS() {
  $('#content').innerHTML = `
    <div class="page-head"><h2>New Sale (POS)</h2></div>
    <div class="pos">
      <div class="panel">
        <h3>Search Medicine</h3>
        <input id="pos-q" placeholder="Type brand or generic name (e.g. Napa, Paracetamol)…" autofocus>
        <div class="table-wrap" id="pos-results" style="margin-top:12px"><div class="empty">Start typing to search</div></div>
        <div id="pos-alts"></div>
      </div>
      <div class="panel"><h3>🛒 Cart</h3><div id="cart"></div></div>
    </div>`;
  $('#pos-q').addEventListener('input', debounce(posSearch));
  renderCart();
}

let lastPosData = { results: [], alternatives: [] };
async function posSearch() {
  const q = $('#pos-q').value.trim();
  if (!q) { $('#pos-results').innerHTML = '<div class="empty">Start typing to search</div>'; $('#pos-alts').innerHTML = ''; return; }
  try {
    lastPosData = await api('/search?q=' + encodeURIComponent(q));
    const row = m => {
      const s = statusOf(m);
      const btn = m.sellable ? `<button class="btn sm primary" data-add="${m.id}">Add</button>` : `<button class="btn sm" disabled>${m.expired ? 'Expired' : m.expiring_soon ? 'Near expiry' : 'No stock'}</button>`;
      return `<tr class="${s.cls}"><td><b>${esc(m.brand_name)}</b>${rxTag(m)}<br><small>${esc(m.generic_name)}</small></td><td>${rackTag(m)}</td><td>${esc(m.batch_no)}</td><td>${esc(m.expiry_date)}</td>
        <td class="num">${m.quantity}</td><td class="num">${m.sell_price.toFixed(2)}</td><td>${s.tag}</td><td>${btn}</td></tr>`;
    };
    const head = '<thead><tr><th>Medicine</th><th>Location</th><th>Batch</th><th>Expiry</th><th class="num">Stock</th><th class="num">Price</th><th>Status</th><th></th></tr></thead>';
    $('#pos-results').innerHTML = lastPosData.results.length
      ? `<table>${head}<tbody>${lastPosData.results.map(row).join('')}</tbody></table>`
      : '<div class="empty">No medicine found with this name</div>';
    const alts = lastPosData.alternatives;
    $('#pos-alts').innerHTML = alts.length ? `<div class="alt-box"><h4>💡 Alternative medicines (same generic)</h4>
      <p class="muted" style="margin:0 0 8px">The requested brand is unavailable. These contain the same active ingredient (<b>${[...new Set(alts.map(a => a.alt_for_generic))].map(esc).join(', ')}</b>):</p>
      <div class="table-wrap"><table>${head}<tbody>${alts.map(row).join('')}</tbody></table></div></div>` : '';
  } catch (e) { toast(e.message, true); }
}
document.addEventListener('click', e => {
  const id = e.target.dataset && e.target.dataset.add;
  if (!id) return;
  const m = [...lastPosData.results, ...lastPosData.alternatives].find(x => x.id == id);
  if (m) addToCart(m);
});

function addToCart(m) {
  const ex = cart.find(c => c.id === m.id);
  if (ex) { if (ex.qty < m.quantity) ex.qty++; else return toast(`Only ${m.quantity} pcs available`, true); }
  else cart.push({ id: m.id, name: m.brand_name, batch: m.batch_no, price: m.sell_price, stock: m.quantity, qty: 1, rx: m.rx_required });
  renderCart();
}

const cartTotal = () => r2(cart.reduce((a, c) => a + c.qty * c.price, 0));
const paidNow = () => posPaid === null ? cartTotal() : Math.min(posPaid, cartTotal());

function updateTotals() {
  const total = cartTotal(), due = r2(total - paidNow());
  const t = $('#cart-total'), d = $('#due-amt'), h = $('#due-hint');
  if (t) t.textContent = money(total);
  if (d) { d.textContent = money(due); d.className = due > 0 ? 'due-pos' : 'due-zero'; }
  if (h) h.textContent = due > 0 && !posCustomer ? '⚠ Select a customer to sell on due.' : '';
}

function renderCart() {
  const el = $('#cart'); if (!el) return;
  if (!cart.length) { el.innerHTML = '<div class="empty">Cart is empty.<br>Search and add medicines.</div>'; return; }
  const total = cartTotal();
  const needRx = cart.some(c => c.rx);
  el.innerHTML = `
    ${cart.map((c, i) => `<div class="cart-item">
      <div><b>${esc(c.name)}</b>${c.rx ? '<span class="tag rx">Rx</span>' : ''}<br><small class="muted">${c.price.toFixed(2)} each · stock ${c.stock}</small></div>
      <input type="number" min="1" max="${c.stock}" value="${c.qty}" data-qty="${i}">
      <div style="text-align:right">${money(c.qty * c.price)}</div>
      <button class="rm" data-rm="${i}" title="Remove">×</button></div>`).join('')}
    <div class="total-row"><span>Total</span><span id="cart-total">${money(total)}</span></div>

    <span class="sect-label">Customer <small class="muted">(optional for cash sale)</small></span>
    ${posCustomer ? `<div class="cust-card"><div><b>${esc(posCustomer.name)}</b> · ${esc(posCustomer.phone)}<br><small>Previous due: ${dueText(posCustomer.balance)}</small></div>
        <button class="btn sm" id="cust-change">Change</button></div>`
      : `<div class="mini-row"><input id="cust-q" placeholder="Search name or phone…" autocomplete="off"><button class="btn sm" id="cust-new">+ New</button></div>
         <div id="cust-results"></div>`}

    <span class="sect-label">Paid amount</span>
    <div class="mini-row"><input type="number" min="0" step="0.01" id="paid-in" value="${paidNow()}"><button class="btn sm" id="paid-full">Full</button></div>
    <div style="margin-top:6px">Due on this bill: <b id="due-amt">${money(r2(total - paidNow()))}</b></div>
    <div class="error" id="due-hint" style="min-height:0;margin:4px 0"></div>

    ${needRx ? `<div class="rx-box"><b>📄 Prescription required</b><br><small>Cart has antibiotic / controlled medicine. Upload the doctor's prescription photo.</small>
      <span class="sect-label">Doctor name (optional)</span><input id="doctor-in" value="${esc(posDoctor)}" placeholder="Dr. …">
      <span class="sect-label">Prescription image *</span><input type="file" id="rx-file" accept="image/*">
      ${posRx ? `<img src="${posRx.dataUrl}" alt="prescription preview"><div><small class="muted">${esc(posRx.name)}</small></div>` : ''}</div>`
      : `<div class="mini-row" style="margin-top:12px"><small class="muted">Optional: attach prescription</small><input type="file" id="rx-file" accept="image/*"></div>
        ${posRx ? `<img src="${posRx.dataUrl}" style="max-height:90px;border-radius:6px;margin-top:6px">` : ''}`}

    <button class="btn primary block" id="confirm-bill" style="margin-top:14px">✔ Confirm Bill</button>
    <button class="btn block" id="clear-cart" style="margin-top:8px">Clear cart</button>`;
  updateTotals();

  el.onchange = async e => {
    if (e.target.dataset.qty !== undefined) {
      const c = cart[e.target.dataset.qty];
      let q = parseInt(e.target.value) || 1;
      if (q > c.stock) { q = c.stock; toast(`Only ${c.stock} pcs available`, true); }
      c.qty = Math.max(1, q); renderCart();
    }
    if (e.target.id === 'rx-file' && e.target.files[0]) {
      try { posRx = { dataUrl: await fileToDataUrl(e.target.files[0]), name: e.target.files[0].name }; renderCart(); }
      catch (er) { toast(er.message, true); }
    }
  };
  el.oninput = debounceCust;
  el.onclick = e => {
    const t = e.target;
    if (t.dataset.rm !== undefined) { cart.splice(t.dataset.rm, 1); if (!cart.length) resetCheckout(); renderCart(); }
    if (t.id === 'paid-full') { posPaid = null; renderCart(); }
    if (t.id === 'cust-change') { posCustomer = null; renderCart(); }
    if (t.id === 'cust-new') customerForm(null, c => { posCustomer = c; renderCart(); });
    const pk = t.closest('[data-pick]');
    if (pk) { posCustomer = custList[pk.dataset.pick]; renderCart(); }
  };
  $('#clear-cart').onclick = () => { cart = []; resetCheckout(); renderCart(); };
  $('#confirm-bill').onclick = confirmBill;
}

let custList = [];
const searchCustomers = debounce(async q => {
  const box = $('#cust-results'); if (!box) return;
  if (!q.trim()) { box.innerHTML = ''; return; }
  try {
    custList = await api('/customers?q=' + encodeURIComponent(q));
    box.innerHTML = custList.length ? `<div class="cust-results">${custList.slice(0, 8).map((c, i) =>
      `<button data-pick="${i}"><span>${esc(c.name)} · ${esc(c.phone)}</span><span>${c.balance > 0 ? 'Due ' + c.balance.toFixed(2) : ''}</span></button>`).join('')}</div>`
      : '<small class="muted">No customer found. Click "+ New".</small>';
  } catch (e) { toast(e.message, true); }
});
function debounceCust(e) {
  const id = e.target.id;
  if (id === 'paid-in') { posPaid = Math.max(0, Number(e.target.value) || 0); updateTotals(); }
  if (id === 'doctor-in') posDoctor = e.target.value;
  if (id === 'cust-q') searchCustomers(e.target.value);
}

async function confirmBill() {
  const due = r2(cartTotal() - paidNow());
  if (due > 0 && !posCustomer) return toast('Select a customer (name & phone) to sell on due', true);
  if (cart.some(c => c.rx) && !posRx) return toast('Upload the prescription image first', true);
  try {
    const sale = await api('/sales', { method: 'POST', body: {
      items: cart.map(c => ({ id: c.id, qty: c.qty })),
      customer_id: posCustomer ? posCustomer.id : null,
      paid: paidNow(), doctor_name: posDoctor, prescription: posRx ? posRx.dataUrl : null
    } });
    cart = []; resetCheckout(); renderCart();
    toast('Bill confirmed. Stock updated.');
    showInvoice(sale); if ($('#pos-q') && $('#pos-q').value) posSearch();
  } catch (err) { toast(err.message, true); }
}

function printButtons(fileName) {
  return `<button class="btn primary" id="inv-print">🖨 Print</button>
    ${window.desktop ? `<button class="btn primary" id="inv-pdf" data-name="${esc(fileName)}">💾 Save as PDF</button>` : ''}`;
}
function wirePrint(layer) {
  $('#inv-print').onclick = () => window.print();
  const b = $('#inv-pdf');
  if (b) b.onclick = async () => { try { const p = await window.desktop.savePdf(b.dataset.name); if (p) toast('PDF saved: ' + p); } catch (e) { toast('Could not save PDF', true); } };
}

function showInvoice(s, layer) {
  openModal(`<div class="receipt">
      <h2>💊 PharmaCare Pharmacy</h2>
      <div class="center">Dhaka, Bangladesh · Hotline: 01XXXXXXXXX</div><hr>
      <div>Invoice : <b>${esc(s.invoice_no)}</b></div>
      <div>Date    : ${esc(s.created_at)}</div>
      <div>Customer: ${esc(s.customer || 'Walk-in')}${s.customer_phone ? ' (' + esc(s.customer_phone) + ')' : ''}</div>
      ${s.doctor_name ? `<div>Doctor  : ${esc(s.doctor_name)}</div>` : ''}
      <div>Cashier : ${esc(s.cashier || '')}</div>
      <table style="width:100%;margin-top:8px"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Total</th></tr></thead><tbody>
      ${s.items.map(i => `<tr><td>${esc(i.name)}${i.returned_qty ? ` <small>(ret ${i.returned_qty})</small>` : ''}</td><td class="num">${i.qty}</td><td class="num">${i.price.toFixed(2)}</td><td class="num">${(i.qty * i.price).toFixed(2)}</td></tr>`).join('')}
      </tbody></table>
      <div class="tot">TOTAL: ${money(s.total)}</div>
      <div style="text-align:right">Paid: ${money(s.paid)}</div>
      ${s.due > 0 ? `<div style="text-align:right;font-weight:700">DUE: ${money(s.due)}</div>` : ''}
      ${s.has_prescription ? '<div class="center"><small>[Prescription copy saved]</small></div>' : ''}
      <p class="center">Thank you! Get well soon 🙏</p>
    </div>
    <div class="modal-actions no-print"><button class="btn" id="inv-close">Close</button>
      ${s.has_prescription ? `<button class="btn" id="inv-rx">📄 View Prescription</button>` : ''}
      ${printButtons(s.invoice_no)}</div>`, false, layer);
  $('#inv-close').onclick = () => closeModal(layer);
  if (s.has_prescription) $('#inv-rx').onclick = () => viewPrescription(s.id);
  wirePrint();
}

/* ---------- Customers & Due ---------- */
function customerForm(c, onSaved) {
  openModal(`<h3>${c ? 'Edit' : 'Add'} Customer</h3>
    <form id="cust-form" class="form-grid">
      <div><label>Name *</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
      <div><label>Phone *</label><input name="phone" value="${esc(c ? c.phone : '')}" placeholder="01XXXXXXXXX" required></div>
      <div class="full"><label>Address</label><input name="address" value="${esc(c ? c.address : '')}"></div>
      ${c ? '' : '<div class="full"><label>Previous due (old khata balance, optional)</label><input type="number" min="0" step="0.01" name="opening_due" value="0"></div>'}
      <div class="full error" id="form-err"></div>
      <div class="full modal-actions"><button type="button" class="btn" id="cancel">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, false, 2);
  $('#cancel').onclick = () => closeModal(2);
  $('#cust-form').onsubmit = async e => {
    e.preventDefault();
    try {
      const saved = await api(c ? '/customers/' + c.id : '/customers', { method: c ? 'PUT' : 'POST', body: Object.fromEntries(new FormData(e.target)) });
      closeModal(2); toast(c ? 'Customer updated' : 'Customer added'); onSaved(saved);
    } catch (err) { $('#form-err').textContent = err.message; }
  };
}

function pageCustomers() {
  $('#content').innerHTML = `
    <div class="page-head"><h2>Customers &amp; Due (Khata)</h2><button class="btn primary" id="add-cust">+ Add Customer</button></div>
    <div class="panel">
      <div class="toolbar"><input id="cust-search" placeholder="Search by name or phone…">
        <select id="cust-filter"><option value="">All customers</option><option value="due">Only with due</option></select></div>
      <div class="table-wrap" id="cust-table"></div>
    </div>`;
  let all = [];
  const render = () => {
    const rows = all.filter(c => $('#cust-filter').value !== 'due' || c.balance > 0.005);
    $('#cust-table').innerHTML = rows.length ? `<table><thead><tr><th>Name</th><th>Phone</th><th>Address</th><th class="num">Due</th><th>Action</th></tr></thead><tbody>
      ${rows.map(c => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(c.phone)}</td><td>${esc(c.address)}</td><td class="num">${dueText(c.balance)}</td>
        <td><button class="btn sm primary" data-ledger="${c.id}">Ledger / Payment</button> <button class="btn sm" data-edit="${c.id}">Edit</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No customers found</div>';
  };
  const load = async () => { try { all = await api('/customers?q=' + encodeURIComponent($('#cust-search').value)); render(); } catch (e) { toast(e.message, true); } };
  $('#cust-search').addEventListener('input', debounce(load));
  $('#cust-filter').addEventListener('change', render);
  $('#add-cust').onclick = () => customerForm(null, load);
  $('#cust-table').onclick = e => {
    if (e.target.dataset.ledger) openLedger(e.target.dataset.ledger, load);
    if (e.target.dataset.edit) customerForm(all.find(c => c.id == e.target.dataset.edit), load);
  };
  load();
}

async function openLedger(id, onChange) {
  try {
    const { customer: c, entries } = await api(`/customers/${id}/ledger`);
    openModal(`<h3>👤 ${esc(c.name)} <small class="muted">· ${esc(c.phone)}</small></h3>
      <div style="font-size:18px;margin:6px 0">Current due: ${dueText(c.balance)}</div>
      ${c.balance > 0.005 ? `<div class="pay-form">
        <div><label>Receive payment (৳)</label><input type="number" min="0" step="0.01" max="${c.balance}" id="pay-amt" value="${c.balance}"></div>
        <div><label>Note (optional)</label><input id="pay-note" placeholder="e.g. cash / bKash"></div>
        <button class="btn primary" id="pay-btn">Receive Payment</button></div>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead><tbody>
      ${entries.length ? entries.map(e => `<tr><td>${esc(e.created_at)}</td><td>${esc(e.type)}</td><td>${esc(e.note)}${e.invoice_no ? ` <small class="muted">(${esc(e.invoice_no)})</small>` : ''}</td>
        <td class="num ${e.amount > 0 ? 'pos-amt' : 'neg'}">${e.amount > 0 ? '+' : ''}${e.amount.toFixed(2)}</td><td class="num"><b>${e.running.toFixed(2)}</b></td></tr>`).join('')
        : '<tr><td colspan="5" class="empty">No transactions yet</td></tr>'}</tbody></table></div>
      <div class="modal-actions"><button class="btn" id="led-close">Close</button></div>`, true);
    $('#led-close').onclick = () => closeModal();
    const pb = $('#pay-btn');
    if (pb) pb.onclick = async () => {
      try {
        await api(`/customers/${id}/payments`, { method: 'POST', body: { amount: $('#pay-amt').value, note: $('#pay-note').value } });
        toast('Payment recorded'); onChange && onChange(); openLedger(id, onChange);
      } catch (e) { toast(e.message, true); }
    };
  } catch (e) { toast(e.message, true); }
}

/* ---------- Sales Return ---------- */
function pageReturns() {
  $('#content').innerHTML = `
    <div class="page-head"><h2>Sales Return</h2></div>
    <div class="panel"><h3>1. Find the invoice</h3>
      <div class="toolbar"><input id="ret-q" placeholder="Invoice no (e.g. INV-2026…), customer name or phone"></div>
      <div class="table-wrap" id="ret-list"></div></div>
    <div id="ret-detail"></div>
    <div class="panel"><h3>Recent returns</h3><div class="table-wrap" id="ret-recent"></div></div>`;
  const loadList = async () => {
    try {
      const rows = await api('/sales?q=' + encodeURIComponent($('#ret-q').value));
      $('#ret-list').innerHTML = rows.length ? `<table><thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th class="num">Total</th><th></th></tr></thead><tbody>
        ${rows.map(s => `<tr><td><b>${esc(s.invoice_no)}</b></td><td>${esc(s.created_at)}</td><td>${esc(s.customer || 'Walk-in')} ${s.phone ? `<small class="muted">${esc(s.phone)}</small>` : ''}</td>
        <td class="num">${s.total.toFixed(2)}</td><td><button class="btn sm primary" data-sel="${s.id}">Select</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No invoice found</div>';
    } catch (e) { toast(e.message, true); }
  };
  const loadRecent = async () => {
    try {
      const rows = await api('/returns');
      $('#ret-recent').innerHTML = rows.length ? `<table><thead><tr><th>Return no</th><th>Date</th><th>Invoice</th><th>Customer</th><th class="num">Refund</th><th class="num">Due adjusted</th><th class="num">Cash back</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.return_no)}</td><td>${esc(r.created_at)}</td><td>${esc(r.invoice_no)}</td><td>${esc(r.customer || 'Walk-in')}</td>
        <td class="num">${r.total_refund.toFixed(2)}</td><td class="num">${r.due_adjusted.toFixed(2)}</td><td class="num">${r.cash_refund.toFixed(2)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No returns yet</div>';
    } catch (e) { toast(e.message, true); }
  };
  $('#ret-q').addEventListener('input', debounce(loadList));
  $('#ret-list').onclick = e => { if (e.target.dataset.sel) selectReturnSale(e.target.dataset.sel, () => { loadList(); loadRecent(); }); };
  loadList(); loadRecent();
}

async function selectReturnSale(id, onDone) {
  try {
    const s = await api('/sales/' + id);
    const canDue = s.customer_id && s.customer_balance > 0.005;
    const box = $('#ret-detail');
    box.innerHTML = `<div class="panel"><h3>2. Return from ${esc(s.invoice_no)} <small class="muted">· ${esc(s.customer || 'Walk-in')} · ${esc(s.created_at)}</small></h3>
      <div class="table-wrap"><table><thead><tr><th>Medicine</th><th class="num">Sold</th><th class="num">Already returned</th><th class="num">Price</th><th>Return qty</th></tr></thead><tbody>
      ${s.items.map(i => { const left = i.qty - i.returned_qty; return `<tr><td>${esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${i.returned_qty}</td><td class="num">${i.price.toFixed(2)}</td>
        <td>${left > 0 ? `<input type="number" class="ret-qty" min="0" max="${left}" value="0" data-item="${i.id}" data-price="${i.price}">` : '<small class="muted">fully returned</small>'}</td></tr>`; }).join('')}
      </tbody></table></div>
      <div class="form-grid" style="margin-top:14px">
        <div><label style="font-weight:600">Refund method</label><select id="ret-mode">
          <option value="cash">Cash refund to customer</option>
          ${canDue ? `<option value="due">Adjust against customer's due (${money(s.customer_balance)})</option>` : ''}</select></div>
        <div><label style="font-weight:600">Reason (optional)</label><input id="ret-reason" placeholder="e.g. wrong medicine"></div>
      </div>
      <div class="total-row"><span>Refund amount</span><span id="ret-total">৳ 0.00</span></div>
      <button class="btn primary" id="ret-go">↩ Process Return &amp; Add Stock Back</button></div>`;
    box.scrollIntoView({ behavior: 'smooth' });
    const calc = () => { const t = [...box.querySelectorAll('.ret-qty')].reduce((a, i) => a + (Number(i.value) || 0) * Number(i.dataset.price), 0); $('#ret-total').textContent = money(t); };
    box.oninput = calc;
    $('#ret-go').onclick = async () => {
      const items = [...box.querySelectorAll('.ret-qty')].map(i => ({ sale_item_id: Number(i.dataset.item), qty: Number(i.value) || 0 })).filter(i => i.qty > 0);
      if (!items.length) return toast('Enter a return quantity first', true);
      try {
        const r = await api('/returns', { method: 'POST', body: { sale_id: s.id, items, refund_mode: $('#ret-mode').value, reason: $('#ret-reason').value } });
        box.innerHTML = ''; toast('Return done. Stock added back.'); onDone(); showReturnSlip(r);
      } catch (e) { toast(e.message, true); }
    };
  } catch (e) { toast(e.message, true); }
}

function showReturnSlip(r) {
  openModal(`<div class="receipt"><h2>💊 PharmaCare Pharmacy</h2><div class="center"><b>RETURN SLIP</b></div><hr>
      <div>Return no: <b>${esc(r.return_no)}</b></div><div>Invoice  : ${esc(r.invoice_no)}</div>
      <div>Date     : ${esc(r.created_at)}</div><div>Customer : ${esc(r.customer || 'Walk-in')}</div>
      ${r.reason ? `<div>Reason   : ${esc(r.reason)}</div>` : ''}
      <table style="width:100%;margin-top:8px"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Total</th></tr></thead><tbody>
      ${r.items.map(i => `<tr><td>${esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${i.price.toFixed(2)}</td><td class="num">${(i.qty * i.price).toFixed(2)}</td></tr>`).join('')}</tbody></table>
      <div class="tot">REFUND: ${money(r.total_refund)}</div>
      ${r.due_adjusted > 0 ? `<div style="text-align:right">Adjusted in due: ${money(r.due_adjusted)}</div>` : ''}
      <div style="text-align:right">Cash given back: ${money(r.cash_refund)}</div></div>
    <div class="modal-actions no-print"><button class="btn" id="inv-close">Close</button>${printButtons(r.return_no)}</div>`);
  $('#inv-close').onclick = () => closeModal();
  wirePrint();
}

/* ---------- Prescriptions ---------- */
function pagePrescriptions() {
  $('#content').innerHTML = `
    <div class="page-head"><h2>Prescription Records</h2></div>
    <div class="panel"><div class="toolbar"><input id="px-q" placeholder="Search invoice, customer, phone or doctor…"></div>
    <div class="table-wrap" id="px-table"></div></div>`;
  const load = async () => {
    try {
      const rows = await api('/prescriptions?q=' + encodeURIComponent($('#px-q').value));
      $('#px-table').innerHTML = rows.length ? `<table><thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Doctor</th><th>Rx medicines sold</th><th>Action</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td><b>${esc(r.invoice_no)}</b></td><td>${esc(r.created_at)}</td><td>${esc(r.customer || 'Walk-in')} ${r.phone ? `<small class="muted">${esc(r.phone)}</small>` : ''}</td>
        <td>${esc(r.doctor_name) || '—'}</td><td style="white-space:normal">${esc(r.rx_meds) || '—'}</td>
        <td><button class="btn sm primary" data-view="${r.id}">View prescription</button> <button class="btn sm" data-inv="${r.id}">Invoice</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">No prescriptions saved yet</div>';
    } catch (e) { toast(e.message, true); }
  };
  $('#px-q').addEventListener('input', debounce(load));
  $('#px-table').onclick = async e => {
    if (e.target.dataset.view) viewPrescription(e.target.dataset.view);
    if (e.target.dataset.inv) { try { showInvoice(await api('/sales/' + e.target.dataset.inv)); } catch (er) { toast(er.message, true); } }
  };
  load();
}

/* ---------- Reports ---------- */
function pageReports() {
  const t = todayStr(), first = t.slice(0, 8) + '01';
  $('#content').innerHTML = `
    <div class="page-head"><h2>Sales Report</h2></div>
    <div class="panel">
      <div class="toolbar" style="align-items:end">
        <div><label style="font-weight:600;font-size:13px">From Date</label><input type="date" id="r-from" value="${first}"></div>
        <div><label style="font-weight:600;font-size:13px">To Date</label><input type="date" id="r-to" value="${t}"></div>
        <button class="btn primary" id="r-go">Show Report</button>
      </div>
    </div>
    <div id="report"></div>`;
  $('#r-go').onclick = async () => {
    try {
      const r = await api(`/reports/sales?from=${$('#r-from').value}&to=${$('#r-to').value}`);
      $('#report').innerHTML = `
        <div class="cards">
          <div class="stat blue"><div class="label">Net Sales</div><div class="value">${money(r.total_sales)}</div><div class="sub">Sales ${money(r.gross_sales)} − Returns ${money(r.total_returns)}</div></div>
          <div class="stat"><div class="label">Net Profit</div><div class="value" style="color:var(--ok)">${money(r.total_profit)}</div><div class="sub">after return adjustment</div></div>
          <div class="stat warn"><div class="label">Invoices</div><div class="value">${r.invoice_count}</div></div>
          <div class="stat red"><div class="label">Due given / collected</div><div class="value" style="font-size:20px">${money(r.due_given)} / ${money(r.due_collected)}</div></div>
        </div>
        <div class="panel"><h3>Invoices (${esc(r.from)} → ${esc(r.to)})</h3>
        ${r.sales.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Date &amp; Time</th><th>Customer</th><th>Cashier</th><th class="num">Items</th><th class="num">Sales</th><th class="num">Paid</th><th class="num">Due</th><th class="num">Profit</th><th></th></tr></thead><tbody>
          ${r.sales.map(s => `<tr><td>${esc(s.invoice_no)}</td><td>${esc(s.created_at)}</td><td>${esc(s.customer || 'Walk-in')}</td><td>${esc(s.cashier)}</td>
            <td class="num">${s.items}</td><td class="num">${s.total.toFixed(2)}</td><td class="num">${s.paid.toFixed(2)}</td><td class="num ${s.due > 0 ? 'due-pos' : ''}">${s.due.toFixed(2)}</td><td class="num" style="color:var(--ok)">${s.profit.toFixed(2)}</td>
            <td><button class="btn sm" data-inv="${s.id}">View</button></td></tr>`).join('')}
          <tr style="font-weight:700;background:#f1f5f9"><td colspan="5">TOTAL (before returns)</td><td class="num">${r.gross_sales.toFixed(2)}</td><td></td><td class="num">${r.due_given.toFixed(2)}</td><td class="num">${r.gross_profit.toFixed(2)}</td><td></td></tr>
          </tbody></table></div>` : '<div class="empty">No sales in this period</div>'}</div>
        ${r.returns.length ? `<div class="panel"><h3>Returns in this period</h3><div class="table-wrap"><table><thead><tr><th>Return no</th><th>Date</th><th>Invoice</th><th>Reason</th><th class="num">Refund</th><th class="num">Profit reversed</th></tr></thead><tbody>
          ${r.returns.map(x => `<tr><td>${esc(x.return_no)}</td><td>${esc(x.created_at)}</td><td>${esc(x.invoice_no)}</td><td>${esc(x.reason)}</td><td class="num">${x.total_refund.toFixed(2)}</td><td class="num">${x.profit_reversed.toFixed(2)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
        ${r.medicines.length ? `<div class="panel"><h3>Medicine-wise Summary (sold)</h3><div class="table-wrap"><table><thead><tr><th>Medicine</th><th class="num">Qty Sold</th><th class="num">Sales</th><th class="num">Profit</th></tr></thead><tbody>
          ${r.medicines.map(m => `<tr><td>${esc(m.name)}</td><td class="num">${m.qty}</td><td class="num">${m.revenue.toFixed(2)}</td><td class="num">${m.profit.toFixed(2)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
      $('#report').onclick = async e => {
        if (e.target.dataset.inv) { try { showInvoice(await api('/sales/' + e.target.dataset.inv)); } catch (er) { toast(er.message, true); } }
      };
    } catch (e) { toast(e.message, true); }
  };
  $('#r-go').click();
}

/* ---------- Boot ---------- */
if (token && user) startApp();
