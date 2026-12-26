//! The one-time code in a message, so that the island can offer to copy it.

/// Says a code is about signing in or paying, wherever it is in the message.
const ABOUT_ACCESS: [&str; 14] = [
    "otp", "otps", "passcode", "verification", "verify", "confirmation", "confirm", "security", "login", "sign", "signin",
    "authentication", "2fa", "access",
];
/// "Zip code", "promo code"...: not that kind.
const OTHER_CODES: [&str; 18] = [
    "zip", "postal", "area", "country", "error", "promo", "coupon", "discount", "voucher", "product", "order", "tracking", "qr", "bar",
    "source", "exit", "status", "pin",
];
/// What a number right after one of these is.
const OTHER_NUMBERS: [&str; 17] = [
    "rs", "inr", "usd", "eur", "gbp", "ending", "order", "ref", "account", "ac", "acct", "card", "invoice", "ticket", "booking", "txn",
    "call",
];
/// How many words a code can be from the word that announces it.
const REACH: usize = 16;
/// In a message that isn't clearly about access.
const SHORT_REACH: usize = 5;

struct Word<'a> {
    text: &'a str,
    lower: String,
    /// What stands between the word before and this one.
    gap: &'a str,
}

fn words(text: &str) -> Vec<Word<'_>> {
    let mut words = Vec::new();
    let mut end = 0;
    let mut start = None;
    for (at, c) in text.char_indices().chain(Some((text.len(), ' '))) {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(at),
            (false, Some(from)) => {
                words.push(Word { text: &text[from..at], lower: text[from..at].to_lowercase(), gap: &text[end..from] });
                (end, start) = (at, None);
            }
            _ => {}
        }
    }
    words
}

fn is_number(word: &Word) -> bool {
    word.text.bytes().all(|b| b.is_ascii_digit())
}

/// The code a message carries: "482913" in "Your OTP is 482 913. Valid for 10 minutes."
///
/// shortcut: it looks for English words ("OTP", "code"), add those of other
/// languages when someone needs them.
pub fn find(text: &str) -> Option<String> {
    let words = words(text);
    let is = |i: usize, list: &[&str]| words.get(i).is_some_and(|w| list.contains(&w.lower.as_str()));
    let before = |i: usize, list: &[&str]| i > 0 && is(i - 1, list);
    let announces = |i: usize| {
        is(i, &["otp", "otps", "passcode"])
            || (is(i, &["code", "codes"]) && !before(i, &OTHER_CODES))
            || (is(i, &["pin"]) && !is(i + 1, &["code"]))
            || (is(i, &["password"]) && before(i, &["time"]))
    };
    let announced: Vec<usize> = (0..words.len()).filter(|&i| announces(i)).collect();
    let about_access = (0..words.len()).any(|i| is(i, &ABOUT_ACCESS));
    let reach = if about_access { REACH } else { SHORT_REACH };
    let distance = |i: usize| announced.iter().map(|a| a.abs_diff(i)).min().filter(|d| *d <= reach);

    // Nearest first; one with letters ("5KX9P") only when there are no numbers.
    let mut best: Option<((bool, usize), String)> = None;
    for (i, word) in words.iter().enumerate() {
        let Some(distance) = distance(i) else { continue };
        let next = words.get(i + 1);
        let number_before = i > 0 && is_number(&words[i - 1]);
        let number_after = next.is_some_and(is_number);
        let len = word.text.len();
        let (letters, code) = if is_number(word) {
            // "482 913" and "4829-1357" are one code; other groups are phone numbers, dates and amounts.
            let half = next.filter(|n| is_number(n) && n.text.len() == len && matches!(len, 3 | 4) && matches!(n.gap, " " | "-"));
            let ends = half.is_some() && !words.get(i + 2).is_some_and(|w| is_number(w) && matches!(w.gap, " " | "-"));
            let joined = |gap: &str, other: &Word| gap.len() == 1 && (!gap.contains(' ') || other.text.len() > 2);
            if number_before && joined(word.gap, &words[i - 1]) {
                continue;
            }
            match half {
                Some(half) if ends => (false, format!("{}{}", word.text, half.text)),
                _ if number_after && next.is_some_and(|n| joined(n.gap, n)) => continue,
                _ if (4..=8).contains(&len) => (false, word.text.to_string()),
                _ => continue,
            }
        } else {
            let mixed = word.text.bytes().any(|b| b.is_ascii_digit()) && word.text.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_uppercase());
            if !about_access || !mixed || !(5..=8).contains(&len) || word.text.contains("XX") {
                continue;
            }
            (true, word.text.to_string())
        };
        // "card no. 1234", "ending in 1234"
        let noun = if before(i, &["no", "number", "id", "in"]) { i - 1 } else { i };
        let money = word.gap.ends_with(['₹', '$', '€', '£', '+']);
        let year = code.len() == 4 && (code.starts_with("19") || code.starts_with("20")) && distance > 3;
        if money || year || (!letters && before(noun, &OTHER_NUMBERS)) {
            continue;
        }
        let rank = (letters, distance);
        if best.as_ref().is_none_or(|(known, _)| rank < *known) {
            best = Some((rank, code));
        }
    }
    best.map(|(_, code)| code)
}

#[cfg(test)]
mod tests {
    use super::find;

    #[test]
    fn finds_the_code_in_a_message() {
        for (text, code) in [
            ("482913 is your WhatsApp code. Don't share it.", "482913"),
            ("Your OTP is 482 913. Valid for 10 minutes.", "482913"),
            ("*123-456* is your verification code", "123456"),
            ("G-482913 is your Google verification code.", "482913"),
            ("Google\nYour Google verification code\nHi, use this code: 771204", "771204"),
            ("OTP for txn of Rs.5000 at Amazon on card ending 1234 is 77120. Valid till 10:30, 26-12-2026.", "77120"),
            ("Dear customer, 4821 is the OTP for your A/c XX5678. Not you? Call 18001234", "4821"),
            ("OTP is 123456.Please do not share it with anyone.", "123456"),
            ("Your order 99887 is out for delivery. Share PIN 4417 with the agent", "4417"),
            ("One-time password: 90817263", "90817263"),
            ("Steam Guard code you need to login to your account: 5KX9P", "5KX9P"),
            ("Your OTP for the card is 482913", "482913"),
            ("Verify your email address\nWelcome to Acme! To finish signing up, enter the code 204816 in the window you left open", "204816"),
        ] {
            assert_eq!(find(text).as_deref(), Some(code), "{text}");
        }
    }

    #[test]
    fn leaves_other_numbers_alone() {
        for text in [
            "Let's meet at 1830 near gate 4521",
            "Use promo code SAVE20 for 20% off orders above 5000",
            "Use coupon code 202612 today",
            "Deliver to PIN code 560001",
            "+91 98765 43210\nCan you send me the code?",
            "The build failed with error code 5003",
            "Your invoice 482913 for ₹12500 is ready. Please verify the amount",
            "The footpath closes in 2027",
            "Your security code expires on 26-12-2026",
            "Never share your OTP with anyone",
            "",
        ] {
            assert_eq!(find(text), None, "{text}");
        }
    }
}
