import { randomBytes } from 'node:crypto';
import { chmod, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { HTTP_DEFAULTS, ProviderHttp, type HttpResult } from '../http-client.js';
import { IyzicoClient } from '../iyzico/client.js';
import type { IyzicoCredential } from '../iyzico/credential.js';
import { initializeRequest } from '../iyzico/initialize.js';
import { classifyRetrieve } from '../iyzico/mapping.js';
import {
  INITIALIZE_SIGNED,
  PROBE_BUYER,
  PROBE_USAGE,
  REFUND_SIGNED,
  RETRIEVE_SIGNED,
  checkSignature,
  parseProbeArgs,
  redact,
  sandboxKey,
  yesNo,
  type ProbeArgs,
  type SignatureCheck,
} from '../iyzico/probe-support.js';
import {
  IYZICO_HOSTS,
  IYZICO_PATHS,
  authHeaders,
  newRandomKey,
  parseIyzicoJson,
  str,
  text,
} from '../iyzico/protocol.js';

// Usage: pnpm --filter @qr/payments iyzico:probe -- --out report.json [--callback url] [--refund]
//        [--no-wait] [--token <token>]
// Run by the account owner in their own terminal against iyzico's SANDBOX only, to settle the
// contract's UNCONFIRMED items (docs/tahsilat.md "G4a"). The keys are read with hidden input,
// kept in memory only and never written; the report holds iyzico's answers without card data.

interface Call {
  readonly step: string;
  readonly method: string;
  readonly path: string;
  readonly httpStatus: number | null;
  readonly failure: string | null;
  readonly body: unknown;
  readonly signature: SignatureCheck;
}

const out = (line: string) => process.stdout.write(line + '\n');

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Reads a line without echoing it (raw mode); refuses without a terminal. */
async function hidden(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) throw new Error('hidden input needs a terminal');
  process.stdout.write(prompt);
  input.setRawMode(true);
  input.resume();
  input.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          done();
          resolve(value);
          return;
        }
        if (char === '\u0003') {
          done();
          reject(new Error('cancelled'));
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    const done = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
    };
    input.on('data', onData);
  });
}

function record(
  step: string,
  method: string,
  path: string,
  result: HttpResult,
  secrets: readonly string[],
  signature: SignatureCheck = 'not_checked(not_signed)',
): Call {
  let body: unknown = null;
  if (result.ok) {
    try {
      body = JSON.parse(result.body.toString('utf8'));
    } catch {
      body = { nonJsonBytes: result.body.length };
    }
  }
  return {
    step,
    method,
    path,
    httpStatus: result.ok ? result.status : null,
    failure: result.ok ? null : result.reason,
    body: redact(body, secrets),
    signature,
  };
}

/** One Checkout Form's retrieve, with its signature checked on its own and what it said. */
function retriever(
  client: IyzicoClient,
  credential: IyzicoCredential,
  calls: Call[],
  observed: Record<string, unknown>,
) {
  const secrets = [credential.apiKey, credential.secretKey];
  return async (step: string, token: string, orderCode: string | null) => {
    const result = await client.post(
      IYZICO_PATHS.retrieve,
      orderCode === null
        ? { locale: 'tr', token }
        : { locale: 'tr', conversationId: orderCode, token },
      false,
    );
    const json = result.ok ? parseIyzicoJson(result.body) : null;
    const signature = checkSignature(json, credential.secretKey, RETRIEVE_SIGNED);
    calls.push(record(step, 'POST', IYZICO_PATHS.retrieve, result, secrets, signature));
    const verdict =
      orderCode === null
        ? null
        : classifyRetrieve(json, { orderCode, token }, credential.secretKey);
    observed[step] = {
      status: str(json?.status),
      paymentStatus: text(json?.paymentStatus),
      fraudStatus: text(json?.fraudStatus),
      errorCode: text(json?.errorCode),
      signature,
      verdict:
        verdict === null
          ? 'not_classified(no_order_code)'
          : verdict.kind === 'payment'
            ? verdict.payment.state
            : verdict.kind === 'not_found'
              ? 'NOT_FOUND'
              : 'MALFORMED:' + verdict.why,
    };
    return json;
  };
}

function client(credential: IyzicoCredential) {
  const http = new ProviderHttp({
    ...HTTP_DEFAULTS,
    safeRetries: 0,
    timeoutMs: 30_000,
    origins: [IYZICO_HOSTS.TEST.api],
  });
  return { http, client: new IyzicoClient(http, credential, newRandomKey) };
}

/** --token: one retrieve of a token from an earlier run, nothing else. */
async function retrieveOnly(token: string, credential: IyzicoCredential): Promise<object> {
  const calls: Call[] = [];
  const observed: Record<string, unknown> = {};
  await retriever(
    client(credential).client,
    credential,
    calls,
    observed,
  )('retrieveToken', token, null);
  return { token, at: new Date().toISOString(), calls, observed };
}

async function initialize(
  iyzico: IyzicoClient,
  credential: IyzicoCredential,
  args: ProbeArgs,
  step: string,
  calls: Call[],
) {
  const orderCode = 'probe-' + randomBytes(6).toString('hex');
  const request = initializeRequest({
    orderCode,
    amountMinor: 100,
    currency: 'TRY',
    returnUrl: args.callback,
    notifyUrl: '',
    sessionExpiresAt: new Date(Date.now() + 30 * 60_000),
    buyer: PROBE_BUYER,
  });
  if (request.kind !== 'request') throw new Error('the probe buyer was refused: ' + request.code);
  const at = Date.now();
  const result = await iyzico.post(IYZICO_PATHS.initialize, request.payload, false);
  const json = result.ok ? parseIyzicoJson(result.body) : null;
  const signature = checkSignature(json, credential.secretKey, INITIALIZE_SIGNED);
  calls.push(
    record(
      step,
      'POST',
      IYZICO_PATHS.initialize,
      result,
      [credential.apiKey, credential.secretKey],
      signature,
    ),
  );
  return { orderCode, at, json, token: str(json?.token), page: str(json?.paymentPageUrl) };
}

async function probe(args: ProbeArgs, credential: IyzicoCredential): Promise<object> {
  const secrets = [credential.apiKey, credential.secretKey];
  const { http, client: iyzico } = client(credential);
  const calls: Call[] = [];
  const observed: Record<string, unknown> = {};
  const retrieve = retriever(iyzico, credential, calls, observed);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(
    new Date(),
  );

  // (a) initialize 1.00 TRY; a second form is never paid (its token is retrieved at the end).
  const main = await initialize(iyzico, credential, args, 'initialize', calls);
  const { orderCode, token, page } = main;
  observed.tokenExpireTime = text(main.json?.tokenExpireTime);
  observed.paymentPageOrigin = page && URL.canParse(page) ? new URL(page).origin : null;
  if (!token) return { orderCode, calls, observed };
  const unpaid = await initialize(iyzico, credential, args, 'initializeNeverPaid', calls);

  // (b) retrieve before payment; optionally after a failing test card; then after paying.
  await retrieve('retrieveUnpaid', token, orderCode);
  let paymentId: string | null = null;
  if (!args.noWait) {
    out('Payment page: ' + (page ?? '(none)'));
    const failing = await ask(
      'Optional: try a FAILING sandbox test card on that page, then press Enter (type "skip" and Enter to skip): ',
    );
    if (failing.trim().toLowerCase() !== 'skip') {
      await retrieve('retrieveAfterFailedCard', token, orderCode);
      observed.sameFormTakesAnotherCard = yesNo(
        await ask('Does the same page still accept another card? (y/n): '),
      );
    }
    const answer = await ask(
      'Pay with a sandbox test card, then press Enter (type "skip" and Enter to skip): ',
    );
    observed.paid = answer.trim().toLowerCase() !== 'skip';
    const after = await retrieve('retrievePaid', token, orderCode);
    paymentId = text(after?.paymentId);
  }

  // (c) reporting details by conversation id; (d) the day's list.
  const details = await iyzico.get(IYZICO_PATHS.reportingDetails, {
    paymentConversationId: orderCode,
  });
  calls.push(record('reportingDetails', 'GET', IYZICO_PATHS.reportingDetails, details, secrets));
  const list = await iyzico.get(IYZICO_PATHS.reportingTransactions, {
    transactionDate: today,
    page: '1',
  });
  calls.push(record('reportingList', 'GET', IYZICO_PATHS.reportingTransactions, list, secrets));

  // (e) refund 0.10 with refund v2, then reporting again.
  if (args.refund && paymentId) {
    const refundId = 'probe-refund-' + randomBytes(4).toString('hex');
    const refunded = await iyzico.post(
      IYZICO_PATHS.refund,
      { locale: 'tr', conversationId: refundId, paymentId, price: '0.10', currency: 'TRY' },
      false,
    );
    const json = refunded.ok ? parseIyzicoJson(refunded.body) : null;
    const signature = checkSignature(json, credential.secretKey, REFUND_SIGNED);
    calls.push(record('refundV2', 'POST', IYZICO_PATHS.refund, refunded, secrets, signature));
    const again = await iyzico.get(IYZICO_PATHS.reportingDetails, {
      paymentConversationId: orderCode,
    });
    calls.push(
      record('reportingAfterRefund', 'GET', IYZICO_PATHS.reportingDetails, again, secrets),
    );
  }

  // (f) GET signing variant: Node's SDK signs path + "{}"; the adapter signs the path only.
  const path = IYZICO_PATHS.reportingDetails;
  const variant = await http.request({
    method: 'GET',
    url: `${IYZICO_HOSTS.TEST.api}${path}?paymentConversationId=${encodeURIComponent(orderCode)}`,
    safe: false,
    headers: authHeaders(credential, path, '{}', newRandomKey()),
  });
  calls.push(record('getSignedWithEmptyObject', 'GET', path, variant, secrets));

  // (g) the never-paid form at the end of the run, and how old its token is now.
  if (unpaid.token) {
    await retrieve('retrieveNeverPaidAtEnd', unpaid.token, unpaid.orderCode);
    observed.neverPaidSecondsSinceInitialize = Math.round((Date.now() - unpaid.at) / 1000);
    out(
      'To record what an EXPIRED token answers, run again after its lifetime with: --token ' +
        unpaid.token,
    );
  }
  return { orderCode, today, calls, observed };
}

async function main(): Promise<number> {
  const args = parseProbeArgs(process.argv.slice(2));
  if ('error' in args) {
    process.stderr.write(args.error + '\n' + PROBE_USAGE + '\n');
    return 2;
  }
  out('iyzico SANDBOX probe. Keys are read without echo and never written anywhere.');
  const apiKey = (await hidden('Sandbox API key: ')).trim();
  const secretKey = (await hidden('Sandbox secret key: ')).trim();
  if (!sandboxKey(apiKey) || !sandboxKey(secretKey)) {
    process.stderr.write('Both keys must be sandbox keys (they start with "sandbox-").\n');
    return 2;
  }
  const credential = { apiKey, secretKey };
  const report = args.token
    ? await retrieveOnly(args.token, credential)
    : await probe(args, credential);
  const textOut = JSON.stringify(report, null, 2) + '\n';
  if (textOut.includes(apiKey) || textOut.includes(secretKey))
    throw new Error('refusing to write a report that contains a key');
  // Readable by the owner only: a new file is created so, an existing one is narrowed first.
  try {
    await chmod(args.out, 0o600);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
  }
  await writeFile(args.out, textOut, { mode: 0o600 });
  out('Report written to ' + args.out);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(
      'probe failed: ' + (error instanceof Error ? error.message : 'error') + '\n',
    );
    process.exitCode = 1;
  },
);
