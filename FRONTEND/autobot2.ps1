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
function Read-Lines($p) { ,([Collections.Generic.List[string]][IO.File]::ReadAllLines($p)) }

$javaDir = (Resolve-Path .\android\app\src\main\java\com\autobingwa\app).Path
$enginePath = "$javaDir\EngineCore.java"
$replyPath = "$javaDir\ReplyNative.java"
$botPath = "$javaDir\BotNative.java"
$uiPath = (Get-ChildItem .\src -Recurse -Filter SettingsPage.jsx | Select-Object -First 1).FullName
$offersPath = (Resolve-Path .\src\Offers.jsx).Path
if (Test-Path $botPath) { throw 'The reminder is already added' }

$engine = Read-Lines $enginePath
$reply = Read-Lines $replyPath
$ui = Read-Lines $uiPath
$offers = Read-Lines $offersPath

Edit-Lines $engine 'before' 'java.util.ArrayList<String> due' @'
        BotNative.tick(c);
'@

Edit-Lines $reply 'after' 'static void onTx(' @'
        BotNative.record(c, tx);
'@

Edit-Lines $reply 'replace' 'private static String deliver(' @'
    static String deliver(Context c, JSONObject cfg, String to, String text) {
'@

Edit-Lines $offers 'replace' "<button onClick={() => onSheet('reply', o)}>" @'
                <button onClick={() => onSheet('reply', o)}><span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg></span> Auto Reply</button>
'@

Edit-Lines $ui 'before' 'const SENDERS_KEY' @'
const REMIND_MSG = 'Hi <firstName>, we miss you! Pay to till <till> any time for data, minutes and SMS offers.'
'@

Edit-Lines $ui 'after' 'const cameraRef = useRef(null)' @'
  const remindRef = useRef(null)
'@

Edit-Lines $ui 'after' '<p className="sx-pad st-desc">The KES 5 comes from your airtime.</p>' @'
            <p className="sx-label">Dormant customers</p>
            {sxToggle('Send reminder', 'One SMS to a customer who has stopped buying', 'botRemind')}
            <div className="sx-pad">
              <label className="st-label" htmlFor="bot-days">Days without a purchase</label>
              <input id="bot-days" className="st-field" type="number" min="1" inputMode="numeric"
                value={config.botRemindDays ?? 5} onChange={(e) => updateConfig({ botRemindDays: e.target.value })} />
              <label className="st-label" htmlFor="bot-till">Till number</label>
              <input id="bot-till" className="st-field" inputMode="numeric" value={config.botTill || ''}
                onChange={(e) => updateConfig({ botTill: e.target.value })} />
              <label className="st-label" htmlFor="bot-msg">Reminder message</label>
              <p className="st-desc">Tap a placeholder to add it to your message.</p>
              <div className="st-chips" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
                {['<firstName>', '<surname>', '<till>', '<days>'].map((tag) => (
                  <button key={tag} type="button" className="st-chip" onClick={() => {
                    const text = config.botRemindMsg ?? REMIND_MSG
                    const el = remindRef.current
                    const at = el ? el.selectionStart : text.length
                    const end = el ? el.selectionEnd : text.length
                    updateConfig({ botRemindMsg: text.slice(0, at) + tag + text.slice(end) })
                  }}>{tag}</button>
                ))}
              </div>
              <textarea id="bot-msg" ref={remindRef} className="st-field" rows="4"
                value={config.botRemindMsg ?? REMIND_MSG}
                onChange={(e) => updateConfig({ botRemindMsg: e.target.value })} />
              {!config.botTill && <p className="st-err">Enter your till number, or remove &lt;till&gt; from the message.</p>}
            </div>
'@

$bot = @'
package com.autobingwa.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.Calendar;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

// AutoBot: one reminder SMS to customers who have stopped buying
final class BotNative {
    private static final Object DATA = new Object();
    private static final ExecutorService SENDER = Executors.newSingleThreadExecutor();
    private static final long EVERY_MS = 10 * 60_000L;
    private static final int PER_ROUND = 5;
    private static final String DEFAULT_MSG =
        "Hi <firstName>, we miss you! Pay to till <till> any time for data, minutes and SMS offers.";
    private static long lastRun = 0;
    private BotNative() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("autobingwa_bot", Context.MODE_PRIVATE);
    }

    private static String last9(String phone) {
        String d = phone.replaceAll("\\D", "");
        return d.length() < 9 ? "" : d.substring(d.length() - 9);
    }

    // Remembers each customer's latest completed purchase
    static void record(Context c, JSONObject tx) {
        try {
            if (!"Completed".equals(tx.optString("status"))) return;
            String id = last9(tx.optString("phone"));
            if (id.isEmpty()) return;
            long at = tx.optLong("completedAt", tx.optLong("createdAt"));
            synchronized (DATA) {
                JSONObject old = new JSONObject(prefs(c).getString("c_" + id, "{}"));
                if (at <= old.optLong("t", 0)) return;
                String name = tx.optString("name").trim();
                JSONObject now = new JSONObject().put("t", at).put("p", tx.optString("phone"))
                    .put("n", name.isEmpty() ? old.optString("n") : name).put("r", false);
                prefs(c).edit().putString("c_" + id, now.toString()).apply();
            }
        } catch (Exception e) {
            EngineCore.note(c, "AutoBot record: " + e);
        }
    }

    private static String title(String s) {
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase(Locale.ROOT) + s.substring(1).toLowerCase(Locale.ROOT);
    }

    static synchronized void tick(Context ctx) {
        final Context c = ctx.getApplicationContext();
        long now = System.currentTimeMillis();
        if (now - lastRun < EVERY_MS) return;
        lastRun = now;
        try {
            SharedPreferences sp = prefs(c);
            if (!sp.getBoolean("seeded", false)) {
                JSONArray history = EngineCore.recent(c);
                for (int i = 0; i < history.length(); i++) {
                    JSONObject row = history.optJSONObject(i);
                    if (row != null) record(c, row);
                }
                sp.edit().putBoolean("seeded", true).apply();
            }
            JSONObject snap = EngineStore.snapshot(c);
            JSONObject cfg = snap.optJSONObject("config");
            if (cfg == null || !cfg.optBoolean("botRemind", false)) return;
            int hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
            if (hour < 8 || hour >= 20) return; // no messages at night
            String message = cfg.optString("botRemindMsg", DEFAULT_MSG).trim();
            String till = cfg.optString("botTill", "").trim();
            if (message.isEmpty()) return;
            if (message.contains("<till>") && till.isEmpty()) {
                EngineCore.note(c, "AutoBot: enter the till number to send reminders");
                return;
            }
            int days = Math.max(1, cfg.optInt("botRemindDays", 5));
            JSONArray blocked = snap.optJSONArray("blacklist");
            JSONObject replies = snap.optJSONObject("replies");
            final JSONObject via = replies == null ? new JSONObject() : replies;

            int count = 0;
            for (Map.Entry<String, ?> entry : sp.getAll().entrySet()) {
                String key = entry.getKey();
                if (!key.startsWith("c_")) continue;
                boolean isBlocked = false;
                for (int i = 0; blocked != null && i < blocked.length(); i++) {
                    if (key.equals("c_" + blocked.optString(i))) isBlocked = true;
                }
                if (isBlocked) continue;
                JSONObject who;
                synchronized (DATA) {
                    who = new JSONObject(sp.getString(key, "{}"));
                    if (who.optBoolean("r") || now - who.optLong("t", now) < days * 86_400_000L) continue;
                    who.put("r", true); // marked first, so nobody gets it twice
                    sp.edit().putString(key, who.toString()).commit();
                }
                String[] w = who.optString("n").trim().split("\\s+");
                final String phone = who.optString("p");
                final String text = message
                    .replace("<firstName>", w[0].isEmpty() ? "Customer" : title(w[0]))
                    .replace("<surname>", w.length > 1 ? title(w[w.length - 1]) : "")
                    .replace("<till>", till)
                    .replace("<days>", String.valueOf(days));
                SENDER.execute(new Runnable() {
                    @Override public void run() {
                        EngineCore.note(c, "AutoBot reminder to " + phone + ": "
                            + ReplyNative.deliver(c, via, phone, text));
                    }
                });
                if (++count >= PER_ROUND) break;
            }
        } catch (Exception e) {
            EngineCore.note(c, "AutoBot reminder: " + e);
        }
    }
}
'@

foreach ($p in $enginePath, $replyPath, $uiPath, $offersPath) { Copy-Item $p "$p.bak2" -Force }
[IO.File]::WriteAllLines($enginePath, $engine)
[IO.File]::WriteAllLines($replyPath, $reply)
[IO.File]::WriteAllLines($uiPath, $ui)
[IO.File]::WriteAllLines($offersPath, $offers)
[IO.File]::WriteAllText($botPath, $bot)
Write-Host 'Reminder and green icon added'