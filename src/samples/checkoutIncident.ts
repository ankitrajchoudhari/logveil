/**
 * Generates a realistic, entirely synthetic incident log: a checkout service
 * whose database pool was shrunk by a config change during a deploy.
 *
 * All credentials are random and fake. They are assembled at runtime from
 * fragments so the repository itself never contains anything that looks like
 * a real key to secret scanners.
 */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateCheckoutIncident(seed = 20261130, totalSeconds = 1500): string {
  const rand = mulberry32(seed);
  const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
  const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)];
  const chars = (alphabet: string, n: number) =>
    Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
  const UPPER_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const URLSAFE = ALNUM + '-_';

  // Fake credentials, built from parts.
  const awsKey = ['AK', 'IA'].join('') + chars(UPPER_DIGITS, 16);
  const ghToken = ['gh', 'p_'].join('') + chars(ALNUM, 36);
  const stripeKey = ['sk', 'live', ''].join('_') + chars(ALNUM, 24);
  const dbPassword = chars(ALNUM, 6) + '!' + chars(ALNUM, 5);
  const jwt = ['ey', 'J'].join('') + chars(URLSAFE, 30) + '.' + ['ey', 'J'].join('') + chars(URLSAFE, 60) + '.' + chars(URLSAFE, 43);
  const sessionSecret = chars(ALNUM, 40);

  const users = [
    'priya.nair@gmail.com', 'rahul.verma@outlook.com', 'ananya.iyer@yahoo.in',
    'karthik.r@gmail.com', 'meera.joshi@protonmail.com', 'arjun.mehta@gmail.com',
    'sneha.kulkarni@hotmail.com', 'vikram.s@rediffmail.com',
  ];
  const phones = ['+91 98450 12873', '9123456780', '+91-9988776655', '8899001122'];
  const clientIps = ['49.207.12.88', '106.51.79.240', '157.47.6.19', '223.186.44.3', '117.99.230.71'];
  const dbHost = '10.0.3.12';
  const routes = ['GET /api/cart', 'GET /api/products', 'POST /api/cart/items', 'GET /api/user/addresses'];

  const start = Date.UTC(2026, 10, 27, 8, 20, 0);
  const deployAt = 600; // seconds in
  const out: string[] = [];
  const stamp = (s: number) => new Date(start + s * 1000).toISOString().replace('Z', '+00:00');
  const reqId = () => `req-${chars('0123456789abcdef', 8)}`;
  const thread = () => `http-nio-8080-exec-${int(1, 48)}`;
  const log = (s: number, level: string, logger: string, msg: string) =>
    out.push(`${stamp(s)} ${level.padEnd(5)} [${thread()}] ${logger} - ${msg}`);

  // Startup, with the kind of config dump that leaks secrets in real life.
  log(0, 'INFO', 'c.s.checkout.Application', 'Starting CheckoutService v2.13.4 on pod checkout-7f9c5d-x2kqp');
  log(0, 'DEBUG', 'c.s.checkout.config.Env', `Loaded env: AWS_ACCESS_KEY_ID=${awsKey} REGION=ap-south-1`);
  log(1, 'INFO', 'com.zaxxer.hikari.HikariDataSource', `HikariPool-1 - Starting with url=postgres://checkout_svc:${dbPassword}@${dbHost}:5432/orders maxPoolSize=50`);
  log(1, 'DEBUG', 'c.s.checkout.payments.Client', `Payment client ready, api_key=${stripeKey}`);
  log(2, 'DEBUG', 'c.s.checkout.session.Store', `session_secret: ${sessionSecret}`);
  log(2, 'INFO', 'c.s.checkout.Application', 'Started CheckoutService in 8.214 seconds');

  for (let s = 3; s < totalSeconds; s++) {
    const afterDeploy = s >= deployAt;
    const rps = afterDeploy ? int(9, 14) : int(6, 11);

    if (s === deployAt) {
      log(s, 'INFO', 'c.s.checkout.Application', 'Rolling restart: CheckoutService v2.14.0 (build 4471)');
      log(s, 'INFO', 'c.s.ci.DeployHook', `Artifact pulled with token ${ghToken}`);
      log(s, 'INFO', 'com.zaxxer.hikari.HikariDataSource', `HikariPool-1 - Starting with url=postgres://checkout_svc:${dbPassword}@${dbHost}:5432/orders maxPoolSize=5`);
      log(s, 'WARN', 'c.s.checkout.config.Env', 'DB_POOL_MAX overridden by values-prod.yaml: 5 (previous 50)');
      continue;
    }

    for (let r = 0; r < rps; r++) {
      const user = pick(users);
      const ip = pick(clientIps);
      const latency = afterDeploy ? int(180, 2600) : int(18, 140);
      log(s, 'INFO', 'c.s.checkout.web.AccessLog', `${pick(routes)} 200 ${latency}ms user=${user} ip=${ip} ${reqId()}`);
    }

    if (rand() < (afterDeploy ? 0.9 : 0.25)) {
      const user = pick(users);
      const amount = int(299, 18999);
      if (afterDeploy && rand() < 0.75) {
        log(s, 'WARN', 'com.zaxxer.hikari.pool.HikariPool', `HikariPool-1 - Connection wait ${int(2200, 29800)}ms, active=5 idle=0 waiting=${int(14, 96)}`);
        log(s, 'ERROR', 'c.s.checkout.orders.OrderService', `Checkout failed for user=${user} amount=${amount} ${reqId()}`);
        out.push('org.springframework.dao.DataAccessResourceFailureException: Unable to acquire JDBC Connection');
        out.push('\tat org.springframework.orm.jpa.vendor.HibernateJpaDialect.convertHibernateAccessException(HibernateJpaDialect.java:275)');
        out.push('\tat com.example.checkout.orders.OrderService.placeOrder(OrderService.java:118)');
        out.push('\tat com.example.checkout.web.CheckoutController.checkout(CheckoutController.java:64)');
        out.push('Caused by: java.sql.SQLTransientConnectionException: HikariPool-1 - Connection is not available, request timed out after 30000ms.');
        out.push('\tat com.zaxxer.hikari.pool.HikariPool.createTimeoutException(HikariPool.java:696)');
        out.push('\t... 87 common frames omitted');
        if (rand() < 0.3) {
          log(s, 'ERROR', 'c.s.checkout.payments.Client', `POST https://api.payments.example/v1/charges failed: 504 Gateway Timeout after 30001ms ${reqId()}`);
        }
      } else {
        log(s, 'INFO', 'c.s.checkout.orders.OrderService', `Order placed for user=${user} amount=${amount} items=${int(1, 6)} ${reqId()}`);
      }
    }

    if (s % 47 === 0) {
      log(s, 'DEBUG', 'c.s.checkout.auth.Filter', `Authorization: Bearer ${jwt}`);
    }
    if (s % 113 === 0) {
      log(s, 'INFO', 'c.s.checkout.notify.Sms', `OTP sent to ${pick(phones)} for checkout ${reqId()}`);
    }
    if (afterDeploy && s % 60 === 0) {
      log(s, 'WARN', 'c.s.checkout.health.Probe', `Readiness probe slow: ${int(4100, 9800)}ms`);
    }
    if (afterDeploy && s % 90 === 0) {
      log(s, 'ERROR', 'c.s.checkout.health.Probe', 'Liveness probe failed: GET /actuator/health timed out after 10000ms');
    }
    if (s % 30 === 0) {
      log(s, 'INFO', 'c.s.checkout.metrics.Reporter', `jvm.heap.used=${int(410, 690)}MB gc.pause.p99=${int(8, 31)}ms`);
    }
  }

  return out.join('\n') + '\n';
}
