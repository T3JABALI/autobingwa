package com.autobingwa.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import android.util.Log;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import org.json.JSONArray;
import org.json.JSONObject;

// The transaction list on disk: one row per transaction. A change writes only the rows that changed.
final class TxDb extends SQLiteOpenHelper {
    private static final String TAG = "AutoBingwa";
    private static TxDb inst = null;

    // id -> { order, rev, appRev } of what is stored on disk right now
    private final HashMap<String, long[]> known = new HashMap<>();
    private long nextSeq = 1;
    private volatile boolean resync = false; // a write failed: the next save rewrites everything

    static synchronized TxDb get(Context c) {
        if (inst == null) inst = new TxDb(c.getApplicationContext());
        return inst;
    }

    private TxDb(Context c) { super(c, "autobingwa_tx.db", null, 1); }

    @Override public void onConfigure(SQLiteDatabase db) {
        db.enableWriteAheadLogging();
    }
    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE tx (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, rev INTEGER NOT NULL, "
            + "appRev INTEGER NOT NULL, json TEXT NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldV, int newV) { }

    static final class Row {
        final String id, json;
        final long seq, rev, app;
        Row(String id, long seq, long rev, long app, String json) {
            this.id = id; this.seq = seq; this.rev = rev; this.app = app; this.json = json;
        }
    }

    static final class Batch {
        boolean wipe = false;
        final ArrayList<Row> up = new ArrayList<>();
        final ArrayList<String> del = new ArrayList<>();
        boolean isEmpty() { return !wipe && up.isEmpty() && del.isEmpty(); }
    }

    // All saved rows in their original order, or null when the database is empty (first start after the update)
    JSONArray loadAll() {
        try {
            SQLiteDatabase db = getReadableDatabase();
            Cursor c = db.rawQuery("SELECT id, seq, rev, appRev, json FROM tx ORDER BY seq", null);
            JSONArray out = new JSONArray();
            known.clear();
            nextSeq = 1;
            resync = false;
            try {
                while (c.moveToNext()) {
                    try {
                        out.put(new JSONObject(c.getString(4)));
                        known.put(c.getString(0), new long[] { c.getLong(1), c.getLong(2), c.getLong(3) });
                        nextSeq = Math.max(nextSeq, c.getLong(1) + 1);
                    } catch (Exception bad) {
                        Log.e(TAG, "tx row unreadable, skipped", bad);
                    }
                }
            } finally {
                c.close();
            }
            return out.length() == 0 ? null : out;
        } catch (Throwable t) {
            Log.e(TAG, "tx db read", t);
            return null;
        }
    }

    // Works out which rows changed since the last save. The caller holds EngineCore's lock, because the rows change under it.
    // Only the changed rows are turned into text, so this stays small.
    Batch diff(JSONArray rows) {
        Batch b = new Batch();
        if (resync) {
            known.clear();
            b.wipe = true;
            resync = false;
        }
        HashSet<String> present = new HashSet<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject o = rows.optJSONObject(i);
            if (o == null) continue;
            String id = o.optString("id", "");
            if (id.isEmpty()) continue;
            present.add(id);
            long rev = o.optLong("rev", 1);
            long app = o.optLong("appRev", -1);
            long[] k = known.get(id);
            if (k != null && k[1] == rev && k[2] == app) continue; // unchanged
            long seq = k != null ? k[0] : nextSeq++;
            known.put(id, new long[] { seq, rev, app });
            b.up.add(new Row(id, seq, rev, app, o.toString()));
        }
        for (Iterator<String> it = known.keySet().iterator(); it.hasNext(); ) {
            String id = it.next();
            if (!present.contains(id)) {
                it.remove();
                b.del.add(id); // trimmed out of the list
            }
        }
        return b;
    }

    // The disk write. Runs outside the lock, in one transaction, so it is all-or-nothing.
    boolean apply(Batch b) {
        try {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                if (b.wipe) db.execSQL("DELETE FROM tx");
                SQLiteStatement up = db.compileStatement(
                    "INSERT OR REPLACE INTO tx (id, seq, rev, appRev, json) VALUES (?, ?, ?, ?, ?)");
                for (Row r : b.up) {
                    up.clearBindings();
                    up.bindString(1, r.id);
                    up.bindLong(2, r.seq);
                    up.bindLong(3, r.rev);
                    up.bindLong(4, r.app);
                    up.bindString(5, r.json);
                    up.executeInsert();
                }
                up.close();
                SQLiteStatement del = db.compileStatement("DELETE FROM tx WHERE id = ?");
                for (String id : b.del) {
                    del.clearBindings();
                    del.bindString(1, id);
                    del.executeUpdateDelete();
                }
                del.close();
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            return true;
        } catch (Throwable t) {
            Log.e(TAG, "tx db write", t);
            resync = true; // the next save rewrites everything, so nothing stays out of step
            return false;
        }
    }
}