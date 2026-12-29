$ErrorActionPreference = 'Stop'

function Edit-Lines($lines, $mode, $start, $text) {
  $hits = @(0..($lines.Count - 1) | Where-Object { $lines[$_].Trim().StartsWith($start) })
  if ($hits.Count -ne 1) { throw "Expected 1 match, found $($hits.Count): $start" }
  $i = $hits[0]
  $new = [string[]]($text -split "`r?`n")
  if ($mode -eq 'before') { $lines.InsertRange($i, $new) }
  elseif ($mode -eq 'after') { $lines.InsertRange($i + 1, $new) }
  else { $lines.RemoveAt($i); $lines.InsertRange($i, $new) }
}

$javaPath = (Resolve-Path .\android\app\src\main\java\com\autobingwa\app\EngineCore.java).Path
$uiPath = (Get-ChildItem .\src -Recurse -Filter SettingsPage.jsx | Select-Object -First 1).FullName
$j = [Collections.Generic.List[string]][IO.File]::ReadAllLines($javaPath)
$u = [Collections.Generic.List[string]][IO.File]::ReadAllLines($uiPath)
if (($j -join "`n") -match 'AutoBot') { throw 'AutoBot is already in EngineCore.java' }

Edit-Lines $j 'after' 'private EngineCore() {}' @'

    // ---------- AutoBot: inactive customer line ----------
    private static final Pattern LINE_INACTIVE = Pattern.compile(
        "customer\\s+line\\s+is\\s+inactive", Pattern.CASE_INSENSITIVE);
    private static final Pattern TOPUP_REFUSED = Pattern.compile(
        "insufficient|not\\s+enough|failed|unable|not\\s+successful", Pattern.CASE_INSENSITIVE);

    private static boolean lineInactive(String text) {
        return text != null && LINE_INACTIVE.matcher(text).find();
    }

    // Puts the payment back in the queue to get airtime first. False means: stop here.
    private static boolean queueTopUp(Context c, String id, JSONArray rs) {
        JSONObject now = row(c, id);
        if (now != null && now.optBoolean("toppedUp", false)) {
            rs.put(resp("-", "AutoBot: the line is still inactive after the top-up. Stopped."));
            return false;
        }
        JSONObject cfg = EngineStore.snapshot(c).optJSONObject("config");
        if (cfg == null || !cfg.optBoolean("botTopUp", false)) {
            diag(c, "AutoBot: line inactive, top-up " + (cfg != null && cfg.has("botTopUp") ? "is off" : "setting not received"));
            return false;
        }
        if (wasReleased(c, id)) return false;
        rs.put(resp("-", "AutoBot: the line is inactive. Sending KES 5 airtime, then retrying."));
        clearDialed(c, id);
        update(c, id, obj("status", "Pending", "needsTopUp", true,
            "completedAt", JSONObject.NULL, "responses", copyOf(rs)));
        pump(c);
        return true;
    }
'@

Edit-Lines $j 'after' 'EngineRules.Conf conf = isPayment ? null' @'
            if (!isPayment && lineInactive(text)) conf = new EngineRules.Conf("failed", null, null);
'@

Edit-Lines $j 'replace' 'JSONArray carry = startTx' @'
        JSONArray carry = startTx.optBoolean("needsTopUp") || startTx.optInt("pendingRetries", 0) + startTx.optInt("failedRetries", 0) > 0
'@

Edit-Lines $j 'before' 'Waiter deferred = null;' @'
        if (startTx.optBoolean("needsTopUp", false)) {
            // Marked before dialing, so one payment can never send airtime twice
            update(c, id, obj("needsTopUp", false, "toppedUp", true));
            diag(c, "AutoBot: sending KES 5 airtime to " + phone);
            UssdFlow.allowRetry = false;
            UssdFlow.soldCheck = null;
            JSONObject sent = runUssdGuarded(c, "*140*5*" + phone + "#", "Advanced", new JSONObject(),
                slot, stepMs, keyMs, totalMs);
            JSONArray screens = sent.optJSONArray("responses");
            String last = "";
            for (int n = 0; screens != null && n < screens.length(); n++) {
                carry.put(screens.opt(n));
                JSONObject s = screens.optJSONObject(n);
                if (s != null) last = s.optString("text", "");
            }
            if ("error".equals(sent.optString("status", "error")) || TOPUP_REFUSED.matcher(last).find()) {
                carry.put(resp("-", "AutoBot: airtime was not sent, so the purchase was not retried. "
                    + sent.optString("message", "")));
                update(c, id, obj("status", "Failed", "outcome", "failed",
                    "completedAt", System.currentTimeMillis(), "responses", copyOf(carry)));
                Notifier.alert(c, "failed", "Failed: " + label, "AutoBot could not send airtime");
                return;
            }
            carry.put(resp("-", "AutoBot: airtime request dialed. Retrying the purchase once."));
            update(c, id, obj("responses", copyOf(carry)));
            Thread.sleep(8000); // give the airtime time to arrive
        }
'@

Edit-Lines $j 'before' "// 2) otherwise Safaricom's SMS decides" @'
            boolean inactive = lineInactive(smsText);
            for (int n = 0; src != null && n < src.length(); n++) {
                JSONObject s = src.optJSONObject(n);
                if (s != null && lineInactive(s.optString("text", ""))) inactive = true;
            }
            if (inactive && !(w.got != null && "success".equals(w.got.status))) {
                conf = new EngineRules.Conf("failed", null, null);
            }
'@

Edit-Lines $j 'before' 'if (alreadyRec && afterPending)' @'
            if (inactive && !ok) kind = "inactive";
'@

Edit-Lines $j 'replace' 'charge(c); // the engine dialed' @'
        if (!startTx.optBoolean("needsTopUp", false)) charge(c); // one token per payment, the AutoBot retry is free
'@

Edit-Lines $j 'before' 'if ("failed".equals(kind)) {' @'
                        if (!ok && lineInactive(w.text)) kind = "inactive";
'@

Edit-Lines $j 'after' 'if ("conn".equals(kind)) kind = "pending";' @'
        if ("inactive".equals(kind)) {
            if (queueTopUp(c, id, rs)) return;
            kind = "stop";
        }
'@

Edit-Lines $j 'replace' '"completedAt", JSONObject.NULL, "outcome", JSONObject.NULL, "failedRetries", 0,' @'
            "completedAt", JSONObject.NULL, "outcome", JSONObject.NULL, "failedRetries", 0, "toppedUp", false, "needsTopUp", false,
'@

Edit-Lines $j 'replace' '"fallbackPending", false, "completedAt", JSONObject.NULL));' @'
                "fallbackPending", false, "completedAt", JSONObject.NULL, "toppedUp", false, "needsTopUp", false));
'@

Edit-Lines $u 'before' '<p className="sx-label">My customers</p>' @'
            <p className="sx-label">AutoBot</p>
            <button className="sx-item" onClick={() => { setNotice(''); setScreen('autobot') }}>
              <span><strong>AutoBot</strong><small>Automatic actions for your customers</small></span>
              <Chevron />
            </button>
'@

Edit-Lines $u 'before' "{screen === 'edit' && (" @'
        {screen === 'autobot' && (
          <div className="sx">
            <div className="st-head">
              <button className="st-icon" onClick={() => setScreen('main')} aria-label="Back to settings">
                <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
              </button>
              <h1>AutoBot</h1>
            </div>
            <p className="sx-label">Inactive customer line</p>
            {sxToggle('Top up and retry', 'Sends KES 5 airtime to an inactive line, then retries the purchase once', 'botTopUp')}
            <p className="sx-pad st-desc">The KES 5 comes from your airtime.</p>
          </div>
        )}
'@

Copy-Item $javaPath "$javaPath.bak" -Force
Copy-Item $uiPath "$uiPath.bak" -Force
[IO.File]::WriteAllLines($javaPath, $j)
[IO.File]::WriteAllLines($uiPath, $u)
Write-Host 'AutoBot added'