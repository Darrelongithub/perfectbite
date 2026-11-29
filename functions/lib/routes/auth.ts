/**
 * /api/auth/* — the unified Owner / Staff sign-in (migration 0007 redesign).
 *
 * One login form for everyone: username + password/PIN. Admin accounts get
 * the owner session cookie (full admin API access); staff accounts get the
 * staff session cookie (orders only). Permissions are enforced on every
 * /api/admin/* and /api/staff/* handler via requireOwner()/requireStaff() —
 * never by hiding buttons.
 *
 * Legacy endpoints are kept for compatibility:
 *   POST /api/staff/login { staffId, pin }   (kitchen-era staff)
 *   POST /api/admin/login { pin }            (legacy owner PIN)
 * Both still work; the UI uses /api/auth/login.
 */
import { ok, readJson, badRequest, clientIp, assertSameOrigin } from '../http';
import { group, type Handler } from '../route';
import { audit } from '../orders';
import { enforce, clear, hit, LIMITS } from '../ratelimit';
import {
  COOKIE_OWNER,
  COOKIE_STAFF,
  accountFingerprint,
  accountPasswordProblem,
  clearCookie,
  cookieOptions,
  ensureDefaultAdmin,
  findAccount,
  issueSession,
  readSession,
  requireOwner,
  requireStaff,
  sessionCookie,
  verifyAccountPassword,
} from '../crypto';

const GENERIC = 'Invalid username or password.';

async function signInAccount(
  env: Parameters<Handler>[0]['env'],
  request: Request,
  identifier: string,
  password: string,
) {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(env, `staff-pin:${ip}`, LIMITS.staffPin.limit, LIMITS.staffPin.window, 'Too many sign-in attempts.');

  await ensureDefaultAdmin(env);
  const account = await findAccount(env, identifier);

  if (!account || !account.active || account.revoked || !(await verifyAccountPassword(account, password))) {
    await audit(env, { type: 'system', name: 'system' }, 'auth.login.failed', String(identifier ?? '').slice(0, 40), '', ip);
    throw badRequest(GENERIC, { 'auth-password': GENERIC, 's-pin': GENERIC, 'o-pin': GENERIC });
  }

  const prior = await hit(env, `staff-pin:${ip}`, LIMITS.staffPin.limit, LIMITS.staffPin.window);
  if (prior.ok && prior.remaining >= LIMITS.staffPin.limit - 1) {
    await clear(env, `staff-pin:${ip}`);
  }
  await env.DB.prepare('UPDATE staff SET last_login = ? WHERE id = ?')
    .bind(Date.now(), account.id)
    .run();

  const isAdmin = account.account_role === 'admin';
  const fp = await accountFingerprint(account);
  const token = await issueSession(env, {
    k: isAdmin ? 'owner' : 'staff',
    id: account.id,
    name: account.name,
    role: account.role,
    username: account.username ?? undefined,
    accountRole: account.account_role,
    fp,
  });
  await audit(
    env,
    { type: isAdmin ? 'owner' : 'staff', name: account.name },
    isAdmin ? 'auth.owner.signin' : 'auth.staff.signin',
    account.id,
    account.username ?? '',
    ip,
  );

  const user = {
    id: account.id,
    username: account.username,
    name: account.name,
    role: account.role,
    accountRole: account.account_role,
  };
  const opts = cookieOptions(request, env);
  const res = ok(
    { role: isAdmin ? 'admin' : 'staff', user },
    {
      cacheSeconds: 0,
      // Never let a stale cookie from the other role ride along with this
      // session. Cleared first so the new session cookie is the last
      // Set-Cookie header — clients that keep only one header still sign in.
      headers: { 'set-cookie': clearCookie(isAdmin ? 'staff' : 'owner', opts) },
    },
  );
  res.headers.append(
    'set-cookie',
    sessionCookieFor(isAdmin ? 'owner' : 'staff', token, opts),
  );
  return res;
}

function sessionCookieFor(name: 'staff' | 'owner', value: string, opts: ReturnType<typeof cookieOptions>) {
  return sessionCookie(name, value, opts);
}

const login: Handler = async ({ env, request }) => {
  const body = await readJson<{ username?: string; password?: string; pin?: string }>(request);
  const username = String(body.username ?? '').trim();
  const password = String(body.password ?? body.pin ?? '').trim();
  if (!username) throw badRequest('Enter your username.', { 'auth-username': 'Enter your username.' });
  const problem = accountPasswordProblem(password);
  if (problem) throw badRequest(problem, { 'auth-password': problem });
  return signInAccount(env, request, username, password);
};

const session: Handler = async ({ env, request }) => {
  const owner = await requireOwner(env, request).catch(() => null);
  if (owner) {
    return ok(
      {
        signedIn: true,
        role: 'admin',
        user: { id: owner.accountId ?? 'owner', username: owner.username ?? null, name: owner.name, accountRole: 'admin' },
      },
      { cacheSeconds: 0 },
    );
  }
  const staff = await requireStaff(env, request).catch(() => null);
  if (staff) {
    return ok(
      {
        signedIn: true,
        role: staff.accountRole === 'admin' ? 'admin' : 'staff',
        user: { id: staff.staffId, username: staff.username, name: staff.name, role: staff.role, accountRole: staff.accountRole },
      },
      { cacheSeconds: 0 },
    );
  }
  return ok({ signedIn: false, role: null, user: null }, { cacheSeconds: 0 });
};

const logout: Handler = async ({ env, request }) => {
  assertSameOrigin(request, env);
  const opts = cookieOptions(request, env);
  const ownerSession = await readSession(env, COOKIE_OWNER, request).catch(() => null);
  const staffSession = await readSession(env, COOKIE_STAFF, request).catch(() => null);
  if (ownerSession?.k === 'owner') {
    await audit(env, { type: 'owner', name: ownerSession.name ?? 'Owner' }, 'auth.owner.signout', '', '', clientIp(request));
  }
  if (staffSession?.k === 'staff') {
    await audit(env, { type: 'staff', name: staffSession.name ?? 'Staff' }, 'auth.staff.signout', '', '', clientIp(request));
  }
  const res = ok({ message: 'Signed out.' }, { cacheSeconds: 0 });
  res.headers.append('set-cookie', clearCookie('owner', opts));
  res.headers.append('set-cookie', clearCookie('staff', opts));
  return res;
};

group('/api/auth', [
  ['POST', '/login', login],
  ['GET', '/session', session],
  ['POST', '/logout', logout],
]);
