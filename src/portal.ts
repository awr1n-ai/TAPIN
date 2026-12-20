// A small, self-contained mock "expense portal" that the TapIn agent automates.
// It deliberately has one step (verification) that only a human can complete,
// so the agent has a real checkpoint to detect and hand off on.

const CATEGORIES = ["Travel", "Meals", "Office", "Other"] as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function randomCode(length: number): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function page(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} - Acme Expense Portal</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #f4f5f7; margin: 0; padding: 40px 16px; color: #1c2330;
  }
  .card {
    max-width: 480px; margin: 0 auto; background: #fff; border-radius: 12px;
    padding: 32px; box-shadow: 0 1px 3px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.06);
  }
  .brand { font-size: 13px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #6b5bd6; margin-bottom: 4px; }
  h1 { font-size: 20px; margin: 0 0 20px; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 16px 0 6px; color: #4a5168; }
  input, select { width: 100%; padding: 10px 12px; font-size: 14px; border: 1px solid #d7dae0; border-radius: 8px; }
  input:focus, select:focus { outline: 2px solid #6b5bd6; outline-offset: 1px; }
  button { margin-top: 24px; width: 100%; padding: 12px; font-size: 14px; font-weight: 600; border: none;
    border-radius: 8px; background: #6b5bd6; color: #fff; cursor: pointer; }
  button:disabled { background: #c8c3ed; cursor: not-allowed; }
  button.secondary { background: #e9e7fa; color: #4934a8; margin-top: 10px; }
  .error { background: #fdecea; color: #b3261e; padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-bottom: 8px; }
  .success { background: #e6f6ec; color: #16743f; padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-top: 12px; }
  .code { font-size: 28px; font-weight: 700; letter-spacing: 0.3em; text-align: center; padding: 16px;
    background: #f4f2ff; border-radius: 8px; margin: 16px 0; color: #4934a8; }
  .row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eef0f3; font-size: 14px; }
  .muted { color: #8891a7; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <div class="brand">Acme Expense Portal</div>
    ${body}
  </div>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

export async function handlePortalRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/portal/expense" && request.method === "GET") {
    return renderExpenseForm();
  }

  if (url.pathname === "/portal/expense" && request.method === "POST") {
    return handleExpenseSubmit(request);
  }

  if (url.pathname === "/portal/verify" && request.method === "GET") {
    return renderVerifyPage(url.searchParams);
  }

  if (url.pathname === "/portal/complete" && request.method === "GET") {
    return renderCompletePage(url.searchParams);
  }

  return new Response("Not found", { status: 404 });
}

function renderExpenseForm(error?: string): Response {
  return page(
    "Submit Expense",
    `
    <h1>Submit an expense</h1>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    <form id="expense-form" method="POST" action="/portal/expense">
      <label for="payee">Payee</label>
      <input id="payee" name="payee" type="text" required />

      <label for="description">Description</label>
      <input id="description" name="description" type="text" required />

      <label for="amount">Amount (USD)</label>
      <input id="amount" name="amount" type="number" step="0.01" min="0.01" required />

      <label for="category">Category</label>
      <select id="category" name="category">
        ${CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join("")}
      </select>

      <button id="submitBtn" type="submit">Submit expense</button>
    </form>
    `,
  );
}

async function handleExpenseSubmit(request: Request): Promise<Response> {
  const form = await request.formData();
  const payee = String(form.get("payee") ?? "").trim();
  const description = String(form.get("description") ?? "").trim();
  const amountRaw = String(form.get("amount") ?? "").trim();
  const category = String(form.get("category") ?? "").trim();
  const amount = Number(amountRaw);

  if (!payee || !description) {
    return renderExpenseForm("Payee and description are required.");
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return renderExpenseForm("Enter a valid amount greater than zero.");
  }
  if (!CATEGORIES.includes(category as (typeof CATEGORIES)[number])) {
    return renderExpenseForm("Choose a valid category.");
  }

  const ref = `EXP-${randomCode(6)}`;
  const params = new URLSearchParams({
    payee,
    description,
    amount: amount.toFixed(2),
    category,
    ref,
  });
  return new Response(null, {
    status: 303,
    headers: { location: `/portal/verify?${params.toString()}` },
  });
}

function renderVerifyPage(params: URLSearchParams): Response {
  const code = randomCode(6);
  const qs = params.toString();
  return page(
    "Verify Identity",
    `
    <h1>Identity verification required</h1>
    <p class="muted">For your security, confirm the code below before this expense can be processed. This step requires a human.</p>
    <div class="code" id="displayCode">${code}</div>

    <label for="codeInput">Enter the code above</label>
    <input id="codeInput" type="text" maxlength="6" autocomplete="off" />
    <div id="feedback"></div>

    <button id="verifyBtn" type="button" onclick="doVerify()">Verify</button>
    <button id="continueBtn" class="secondary" type="button" style="display:none" onclick="doContinue()">Continue to submit</button>

    <script>
      const expected = ${JSON.stringify(code)};
      const qs = ${JSON.stringify(qs)};
      function doVerify() {
        const input = document.getElementById('codeInput').value.trim().toUpperCase();
        const feedback = document.getElementById('feedback');
        if (input === expected) {
          document.body.setAttribute('data-tapin-status', 'verified');
          feedback.innerHTML = '<div class="success">Verified. You may continue.</div>';
          document.getElementById('verifyBtn').style.display = 'none';
          document.getElementById('continueBtn').style.display = 'block';
        } else {
          document.body.setAttribute('data-tapin-status', 'error');
          feedback.innerHTML = '<div class="error">Incorrect code, please try again.</div>';
        }
      }
      function doContinue() {
        window.location.href = '/portal/complete?' + qs;
      }
    </script>
    `,
  );
}

function renderCompletePage(params: URLSearchParams): Response {
  const payee = params.get("payee") ?? "";
  const description = params.get("description") ?? "";
  const amount = params.get("amount") ?? "";
  const category = params.get("category") ?? "";
  const ref = params.get("ref") ?? "EXP-UNKNOWN";

  return page(
    "Expense Submitted",
    `
    <h1>Expense submitted</h1>
    <p class="muted" data-tapin-page="complete" data-ref="${escapeHtml(ref)}">Reference ${escapeHtml(ref)}</p>
    <div class="row"><span>Payee</span><strong>${escapeHtml(payee)}</strong></div>
    <div class="row"><span>Description</span><strong>${escapeHtml(description)}</strong></div>
    <div class="row"><span>Amount</span><strong>$${escapeHtml(amount)}</strong></div>
    <div class="row"><span>Category</span><strong>${escapeHtml(category)}</strong></div>
    <div class="success">This expense has been recorded.</div>
    `,
  );
}
