//! What JavaScript does with times, numbers and texts, where a file or an answer depends on it.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Number, Value};

const DAY: i64 = 24 * 60 * 60 * 1000;
/// `Date` knows no time further from 1970, in milliseconds.
const LAST_TIME: f64 = 8.64e15;
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// Milliseconds since 1970.
pub fn now() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    let now = since.unwrap_or_default().as_millis() as i64;
    #[cfg(feature = "stand-ins")]
    let now = now + crate::stand_ins::clock();
    now
}

/// `new Date(time).toISOString()`, or `None` where that fails.
pub fn iso(time: f64) -> Option<String> {
    if time.is_nan() || time.abs() > LAST_TIME {
        return None;
    }
    let time = time as i64;
    let (year, month, day) = date_of(time.div_euclid(DAY));
    let rest = time.rem_euclid(DAY);
    let (second, thousandth) = (rest / 1000, rest % 1000);
    let year = match year {
        0..=9999 => format!("{year:04}"),
        _ => format!("{year:+07}"),
    };
    Some(format!(
        "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{thousandth:03}Z",
        second / 3600,
        second / 60 % 60,
        second % 60
    ))
}

/// `Date.parse` for what the services write: ISO 8601, and the date of an HTTP header. A time without
/// its distance from UTC, which JavaScript takes for local time, is taken for UTC.
pub fn parse_date(text: &str) -> Option<i64> {
    let (day, clock, distance) = match text.split_once(' ') {
        Some((_, rest)) => {
            let parts: Vec<_> = rest.split(' ').collect();
            let [day, month, year, clock, "GMT"] = parts[..] else {
                return None;
            };
            let month = MONTHS.iter().position(|it| *it == month)? as i64 + 1;
            (day_of(digits(year)?, month, digits(day)?)?, clock, 0)
        }
        None => {
            let (date, time) = text.split_once('T').unwrap_or((text, "00:00Z"));
            let mut parts = date.splitn(3, '-').map(digits);
            let day = day_of(parts.next()??, parts.next()??, parts.next()??)?;
            let at = time.find(['Z', '+', '-']).unwrap_or(time.len());
            let (clock, distance) = time.split_at(at);
            let distance = match distance.split_at_checked(1) {
                None | Some(("Z", "")) => 0,
                Some((sign, distance)) => {
                    let (hours, minutes) = distance.split_once(':')?;
                    let minutes = digits(hours)? * 60 + digits(minutes)?;
                    minutes * if sign == "-" { -1 } else { 1 }
                }
            };
            (day, clock, distance)
        }
    };
    let (clock, fraction) = clock.split_once('.').unwrap_or((clock, "0"));
    digits(fraction)?;
    let thousandths = digits(&format!("{fraction:0<3}")[..3])?;
    let mut parts = clock.split(':').map(digits);
    let (hour, minute) = (parts.next()??, parts.next()??);
    let second = parts.next().unwrap_or(Some(0))?;
    if hour > 23 || minute > 59 || second > 59 || parts.next().is_some() {
        return None;
    }
    let seconds = (hour * 60 + minute - distance) * 60 + second;
    Some(day * DAY + seconds * 1000 + thousandths)
}

/// A whole number as people write one: no sign, no space.
fn digits(text: &str) -> Option<i64> {
    let all = !text.is_empty() && text.bytes().all(|it| it.is_ascii_digit());
    all.then(|| text.parse().ok()).flatten()
}

/// The day since 1970 of a date of the Gregorian calendar, which begins its years in March here.
fn day_of(year: i64, month: i64, day: i64) -> Option<i64> {
    let year = year - i64::from(month <= 2);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let since = year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400);
    let days = since + of_year - 719_468;
    // Not the 31st of a month that has 30.
    (date_of(days) == (year + i64::from(month <= 2), month, day)).then_some(days)
}

fn date_of(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let (era, day) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let of_year = day - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    (era * 400 + year + i64::from(month <= 2), month, day)
}

/// A number as `JSON.stringify` writes it: whole ones without `.0`.
pub fn number(value: f64) -> Value {
    const LAST_WHOLE: f64 = 9_007_199_254_740_992.0;
    if value.fract() == 0.0 && value.abs() < LAST_WHOLE {
        return (value as i64).into();
    }
    Number::from_f64(value).map_or(Value::Null, Value::Number)
}

/// `Number(value)` for what a service can mean by a number, and 0 for the rest.
pub fn to_number(value: Option<&Value>) -> f64 {
    let number = match value {
        Some(Value::String(text)) => trim(text).parse().ok(),
        Some(Value::Bool(yes)) => Some(f64::from(*yes)),
        Some(value) => value.as_f64(),
        None => None,
    };
    number.filter(|it: &f64| it.is_finite()).unwrap_or(0.0)
}

/// `\s` of a regular expression, and what `trim` takes away.
pub fn is_space(it: char) -> bool {
    it == '\u{feff}' || (it.is_whitespace() && it != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `text.length`: an emoji is two. The half of a character that `json::parse` left as a sign and four
/// digits is one, here and in `characters`.
pub fn length(text: &str) -> usize {
    text.encode_utf16().count() - 4 * text.matches('\u{fdd0}').count()
}

/// As the limits of zod (`z.string().max(…)`) count: an emoji is one.
pub fn characters(text: &str) -> usize {
    text.chars().count() - 4 * text.matches('\u{fdd0}').count()
}

/// The lines as `^` and `$` see them in a regular expression with the flag `m`.
pub fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.split(['\n', '\r', '\u{2028}', '\u{2029}'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_is_written_and_read_as_javascript_does() {
        for (milliseconds, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
            (951_782_399_999, "2000-02-28T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_709_251_199_050, "2024-02-29T23:59:59.050Z"),
            (1_798_675_200_000, "2026-12-31T00:00:00.000Z"),
            (4_107_542_400_000, "2100-03-01T00:00:00.000Z"),
        ] {
            assert_eq!(iso(milliseconds as f64).unwrap(), text);
            assert_eq!(parse_date(text), Some(milliseconds));
        }
        assert_eq!(iso(8.64e15).unwrap(), "+275760-09-13T00:00:00.000Z");
        assert_eq!(iso(-8.64e15).unwrap(), "-271821-04-20T00:00:00.000Z");
        assert!([8.65e15, f64::NAN, f64::INFINITY]
            .map(iso)
            .iter()
            .all(Option::is_none));
    }

    #[test]
    fn a_time_of_a_service_is_read() {
        let time = Some(1_767_225_600_000);
        for text in [
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00.0004567+00:00",
            "2026-01-01T09:00:00+09:00",
            "2025-12-31T19:30-04:30",
            "2026-01-01",
            "Thu, 01 Jan 2026 00:00:00 GMT",
        ] {
            assert_eq!(parse_date(text), time, "{text}");
        }
        for text in [
            "",
            "soon",
            "2026-02-30",
            "2026-13-01",
            "2026-01-01T24:01:00Z",
            "1",
            "-5",
        ] {
            assert_eq!(parse_date(text), None, "{text}");
        }
    }
}
