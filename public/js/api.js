/* 接口请求封装 */
const TOKEN_KEY = 'jy_token';
const USER_KEY = 'jy_user';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY) || ''; },
  set token(v) { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); },
  get user() { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } },
  set user(u) { u ? localStorage.setItem(USER_KEY, JSON.stringify(u)) : localStorage.removeItem(USER_KEY); },
  get isLogin() { return !!this.token; },
  clear() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); }
};

export async function request(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;

  let res;
  try {
    res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('网络异常，请检查服务是否启动');
  }
  let payload = null;
  try { payload = await res.json(); } catch { /* ignore */ }

  if (res.status === 401) {
    auth.clear();
    window.dispatchEvent(new CustomEvent('auth:expired'));
    throw new Error(payload?.message || '请先登录');
  }
  if (!res.ok || (payload && payload.code !== 0)) {
    const err = new Error(payload?.message || `请求失败（${res.status}）`);
    // 带上状态码与响应体：登录页要靠 needCaptcha 决定是否弹出图形验证码，
    // 只传 message 的话调用方只能靠中文文案猜，换个措辞就失效。
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload ? payload.data : null;
}

export const api = {
  home: () => request('/api/home'),
  categories: () => request('/api/categories'),
  products: (query = {}) => {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null)).toString();
    return request(`/api/products?${qs}`);
  },
  product: (id) => request(`/api/products/${id}`),
  shop: (name) => request(`/api/shops/${encodeURIComponent(name)}`),

  login: (body) => request('/api/auth/login', { method: 'POST', body }),
  register: (body) => request('/api/auth/register', { method: 'POST', body }),
  captcha: (scene = 'login') => request(`/api/auth/captcha?scene=${encodeURIComponent(scene)}`),
  sendSms: (phone) => request('/api/auth/sms-code', { method: 'POST', body: { phone } }),
  loginSms: (body) => request('/api/auth/login-sms', { method: 'POST', body }),
  me: () => request('/api/auth/me'),
  updateMe: (body) => request('/api/auth/me', { method: 'PATCH', body }),
  /* 头像：前端先压到 240×240，再以 data URL 提交，返回可存的图片地址 */
  uploadAvatar: (image) => request('/api/auth/avatar', { method: 'POST', body: { image } }),

  /* 扫码登录：出码 → 轮询 → （手机端）确认 */
  qrTicket: () => request('/api/qr/ticket', { method: 'POST' }),
  qrStatus: (ticket) => request(`/api/qr/status?ticket=${encodeURIComponent(ticket)}`),
  qrConfirm: (ticket) => request('/api/qr/confirm', { method: 'POST', body: { ticket } }),
  qrCancel: (ticket) => request('/api/qr/cancel', { method: 'POST', body: { ticket } }),

  cart: () => request('/api/cart'),
  addCart: (body) => request('/api/cart', { method: 'POST', body }),
  updateCart: (id, body) => request(`/api/cart/${id}`, { method: 'PATCH', body }),
  removeCart: (id) => request(`/api/cart/${id}`, { method: 'DELETE' }),
  checkAllCart: (checked) => request('/api/cart/check-all', { method: 'POST', body: { checked } }),
  moveCartToFavorite: (id) => request(`/api/cart/${id}/favorite`, { method: 'POST' }),

  addresses: () => request('/api/addresses'),
  addAddress: (body) => request('/api/addresses', { method: 'POST', body }),
  updateAddress: (id, body) => request(`/api/addresses/${id}`, { method: 'PATCH', body }),
  removeAddress: (id) => request(`/api/addresses/${id}`, { method: 'DELETE' }),

  createOrder: (body) => request('/api/orders', { method: 'POST', body }),
  orderPreview: (body) => request('/api/orders/preview', { method: 'POST', body }),
  orders: (status) => request(`/api/orders${status && status !== 'all' ? `?status=${status}` : ''}`),
  order: (id) => request(`/api/orders/${id}`),
  logistics: (id) => request(`/api/orders/${id}/logistics`),
  orderAction: (id, action) => request(`/api/orders/${id}/${action}`, { method: 'POST' }),

  favorites: () => request('/api/favorites'),
  toggleFavorite: (id) => request(`/api/favorites/${id}`, { method: 'POST' }),
  addReview: (body) => request('/api/reviews', { method: 'POST', body }),

  coupons: () => request('/api/coupons'),
  myCoupons: (status = 'unused') => request(`/api/coupons/mine?status=${status}`),
  claimCoupon: (id) => request(`/api/coupons/${id}/claim`, { method: 'POST' }),

  refundOptions: () => request('/api/refunds/options'),
  createRefund: (body) => request('/api/refunds', { method: 'POST', body }),
  myRefunds: (status = 'all') => request(`/api/refunds?status=${status}`),
  cancelRefund: (id) => request(`/api/refunds/${id}/cancel`, { method: 'POST' }),
  refundPreview: (body) => request('/api/refunds/preview', { method: 'POST', body })
};
