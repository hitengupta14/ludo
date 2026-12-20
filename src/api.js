import { createClient } from '../vendor/supabase.js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../supabase-config.js';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

/** kind: 'game' (the server refused), 'network', 'setup' or 'unknown'. */
export class ApiError extends Error {
  constructor(message, kind = 'unknown') { super(message); this.kind = kind; }
}
function toApiError(error) {
  if (error instanceof ApiError) return error;
  const { code, message = '' } = error;
  if (code === 'P0001') return new ApiError(message, 'game');
  if (code === 'PGRST202' || code === '42501' || code === '42883') return new ApiError('The game database is out of date. Run supabase.sql in the Supabase SQL editor, then reload.', 'setup');
  if (error.name === 'AuthRetryableFetchError' || /fetch|network|load failed|timeout|abort/i.test(message)) return new ApiError('Cannot reach the game server. Check your connection and try again.', 'network');
  console.error(error);
  return new ApiError('Something went wrong on the server. Try again.');
}

export async function rpc(name, args) {
  const { data, error } = await supabase.rpc(`ludo_${name}`, args).abortSignal(AbortSignal.timeout(12000));
  if (error) throw toApiError(error);
  if (data?.error) throw new ApiError(data.error, 'game');
  return data;
}

// ------------------------------------------------------------- session --

export const session = { /** @type {any} */ user: null, /** @type {any} */ profile: null, /** @type {any} */ game: null };
const changed = () => window.dispatchEvent(new CustomEvent('session'));

async function signInAsGuest() {
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error?.code === 'anonymous_provider_disabled') throw new ApiError('Guest play is switched off. Enable anonymous sign-ins in Supabase Authentication.', 'setup');
  if (error) throw toApiError(error);
  return data.user;
}
export async function refreshMe() {
  const me = await rpc('me');
  session.profile = me.profile; session.game = me.game;
  changed();
}
/** Restores the saved session or starts a guest one. */
export async function startSession() {
  const { data, error } = await supabase.auth.getUser();
  if (data.user) session.user = data.user;
  else if (error && error.name !== 'AuthSessionMissingError' && (error.status ?? 0) === 0) throw toApiError(error);
  else {
    if (error && error.name !== 'AuthSessionMissingError') await supabase.auth.signOut({ scope: 'local' });
    session.user = await signInAsGuest();
  }
  await refreshMe();
}
export async function saveProfile(name, avatar) {
  session.profile = (await rpc('save_profile', { p_name: name, p_avatar: avatar })).profile;
  changed();
}

// ------------------------------------------------------------- account --

const AUTH_MESSAGES = {
  email_exists: 'That email already has an account. Sign in instead.',
  user_already_exists: 'That email already has an account. Sign in instead.',
  invalid_credentials: 'That email and password do not match.',
  email_not_confirmed: 'Open the confirmation link in your email first.',
  weak_password: 'Choose a longer or less common password.',
  same_password: 'That is already your password.',
  email_address_invalid: 'Enter a valid email address.',
  validation_failed: 'Enter a valid email address.',
  over_email_send_rate_limit: 'Too many emails were sent. Try again in an hour.',
  over_request_rate_limit: 'Too many attempts. Wait a few minutes.',
};
async function auth(call) {
  const { data, error } = await call;
  if (error) throw AUTH_MESSAGES[error.code] ? new ApiError(AUTH_MESSAGES[error.code], 'game') : toApiError(error);
  return data;
}
const returnUrl = () => location.origin + location.pathname;

/** Turns the guest into a registered player, keeping all progress. */
export async function createAccount(email, password) {
  session.user = (await auth(supabase.auth.updateUser({ email, password }, { emailRedirectTo: returnUrl() }))).user;
  changed();
}
export async function signIn(email, password) {
  session.user = (await auth(supabase.auth.signInWithPassword({ email, password }))).user;
  await refreshMe();
}
export const requestPasswordReset = (email) => auth(supabase.auth.resetPasswordForEmail(email, { redirectTo: returnUrl() }));
export const setPassword = (password) => auth(supabase.auth.updateUser({ password }));
export async function signOut() {
  await auth(supabase.auth.signOut({ scope: 'local' }));
  session.user = await signInAsGuest();
  await refreshMe();
}
export function onPasswordRecovery(callback) {
  supabase.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') setTimeout(callback); });
}

// ------------------------------------------------------------ realtime --

/** Reports that a room changed. The new state is always fetched through ludo_poll. */
export function watchRoom(id, { onChange, onStatus }) {
  const channel = supabase.channel(`room-${id}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'ludo_games', filter: `id=eq.${id}` }, (payload) => onChange(payload.new?.version))
    .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
  return () => { supabase.removeChannel(channel).catch((error) => console.warn('Realtime channel did not close cleanly.', error)); };
}
