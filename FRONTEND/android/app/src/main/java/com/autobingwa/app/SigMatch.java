package com.autobingwa.app;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// Finds the option number to type by what the option says. Tolerates small wording differences.
final class SigMatch {
    private static final Pattern LINE = Pattern.compile("^(\\d{1,2})(?:\\s*[:.)\\-]\\s*|\\s+)(.+)$");
    private static final Pattern MARK = Pattern.compile("(?:^|\\s)(\\d{1,2})\\s*:\\s*");
    private static final List<String> FILLER = Arrays.asList("a", "an", "the", "for", "of");
    // an extra word like these makes it a different product
    private static final List<String> RISKY = Arrays.asList("no", "not", "non", "expiry", "night",
        "midnight", "unlimited", "tunukiwa", "daily", "weekly", "monthly", "sm", "min");

    private SigMatch() {}

    static String norm(String s) {
        if (s == null) return "";
        String t = s.toLowerCase(Locale.ROOT)
            .replaceAll("(?<=[a-z])(?=\\d)|(?<=\\d)(?=[a-z])", " ") // "250mb" -> "250 mb"
            .replaceAll("[^a-z0-9]+", " ").trim();
        StringBuilder b = new StringBuilder();
        for (String w : t.split(" ")) b.append(canon(w)).append(' ');
        return b.toString().trim();
    }

    // Different spellings of the same word
    private static String canon(String w) {
        switch (w) {
            case "sh": case "shs": case "kshs": case "kes": return "ksh";
            case "hrs": case "hour": case "hours": return "hr";
            case "mins": case "minute": case "minutes": return "min";
        }
        if (w.length() > 2 && w.endsWith("s") && !w.endsWith("ss")) return w.substring(0, w.length() - 1);
        return w;
    }

    // each entry: { number, text }
    static List<String[]> parseMenu(String text) {
        List<String[]> out = new ArrayList<>();
        if (text == null) return out;
        for (String raw : text.split("\n")) {
            String line = raw.trim();
            if (line.isEmpty()) continue;
            Matcher mk = MARK.matcher(line);
            List<String> nums = new ArrayList<>();
            List<Integer> begins = new ArrayList<>();
            List<Integer> texts = new ArrayList<>();
            while (mk.find()) {
                nums.add(mk.group(1));
                begins.add(mk.start());
                texts.add(mk.end());
            }
            if (nums.size() >= 2) {
                for (int i = 0; i < nums.size(); i++) {
                    int end = i + 1 < nums.size() ? begins.get(i + 1) : line.length();
                    String t = line.substring(texts.get(i), end).trim();
                    if (!t.isEmpty()) out.add(new String[] { nums.get(i), t });
                }
                continue;
            }
            Matcher m = LINE.matcher(line);
            if (m.find()) out.add(new String[] { m.group(1), m.group(2).trim() });
        }
        return out;
    }

    // True when one letter added, removed or changed turns a into b (words of 4+ letters only)
    private static boolean close(String a, String b) {
        if (a.length() < 4 || b.length() < 4 || Math.abs(a.length() - b.length()) > 1) return false;
        int i = 0;
        while (i < a.length() && i < b.length() && a.charAt(i) == b.charAt(i)) i++;
        int ra = a.length() >= b.length() ? i + 1 : i;
        int rb = b.length() >= a.length() ? i + 1 : i;
        return a.substring(Math.min(ra, a.length())).equals(b.substring(Math.min(rb, b.length())));
    }

    private static List<String> split(String s, boolean numbers) {
        List<String> out = new ArrayList<>();
        for (String w : s.split(" ")) {
            if (!w.isEmpty() && w.matches("\\d+") == numbers && !FILLER.contains(w)) out.add(w);
        }
        return out;
    }

    // Lower is better. -1 = not the same option.
    private static int score(String want, String have) {
        if (want.replace(" ", "").equals(have.replace(" ", ""))) return 0;
        // sizes, prices and durations must be exactly the same
        List<String> numbers = split(want, true);
        if (!numbers.equals(split(have, true))) return -1;
        List<String> a = split(want, false);
        List<String> b = split(have, false);
        List<String> small = a.size() <= b.size() ? a : b;
        List<String> big = new ArrayList<>(a.size() <= b.size() ? b : a);
        int typos = 0;
        for (String w : small) {
            if (big.remove(w)) continue;
            int at = -1;
            for (int i = 0; i < big.size() && at < 0; i++) if (close(w, big.get(i))) at = i;
            if (at < 0) return -1;
            big.remove(at);
            typos++;
        }
        for (String extra : big) if (RISKY.contains(extra)) return -1;
        if (small.isEmpty() && !big.isEmpty()) return -1;
        if (small.size() + numbers.size() < Math.min(2, a.size() + numbers.size())) return -1;
        return big.size() * 10 + typos;
    }

    // The number to type, or null when nothing fits or two options fit equally well
    static String pick(String rawLabel, String screen) {
        String label = norm(rawLabel);
        if (label.isEmpty()) return null;
        String found = null;
        int best = Integer.MAX_VALUE;
        boolean tie = false;
        for (String[] o : parseMenu(screen)) {
            int s = score(label, norm(o[1]));
            if (s < 0 || s > best) continue;
            tie = s == best;
            best = s;
            found = o[0];
        }
        return tie ? null : found;
    }
}