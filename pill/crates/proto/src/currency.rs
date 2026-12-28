//! How a currency's amounts are written: the digits of its minor unit
//! (ISO 4217), and an amount in minor units as a decimal.

/// How many of a currency's digits are its minor unit's (ISO 4217): the one
/// table an approval's amounts are read, compared and said by, in the
/// record and the hub. The app's (`client/app/src/asks/currency.ts`) is the
/// same, and its test holds the two together.
pub fn minor_digits(currency: &str) -> u32 {
    const NONE: [&str; 17] = ["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"];
    const THREE: [&str; 7] = ["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"];
    const FOUR: [&str; 2] = ["CLF", "UYW"];
    let code = currency.trim().to_ascii_uppercase();
    if NONE.contains(&code.as_str()) {
        0
    } else if THREE.contains(&code.as_str()) {
        3
    } else if FOUR.contains(&code.as_str()) {
        4
    } else {
        2
    }
}

/// An amount in minor units as a decimal of `digits` places: `1250` is
/// `12.50` with two, `1.250` with three and `1250` with none. Placed among
/// its figures, never divided, so no count of digits is too many.
pub fn decimal(minor: impl Into<i128>, digits: u32) -> String {
    let minor = minor.into();
    let sign = if minor < 0 { "-" } else { "" };
    let abs = minor.unsigned_abs();
    if digits == 0 {
        return format!("{sign}{abs}");
    }
    let digits = digits as usize;
    let figures = format!("{abs:0>width$}", width = digits.saturating_add(1));
    let (whole, part) = figures.split_at(figures.len() - digits);
    format!("{sign}{whole}.{part}")
}

/// An amount in a currency's minor units as its decimal: `5000` in `JPY`,
/// `1.250` in `KWD`, `12.50` in `EUR`.
pub fn minor_decimal(minor: impl Into<i128>, currency: &str) -> String {
    decimal(minor, minor_digits(currency))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_is_said_with_its_currencys_own_decimals() {
        for (minor, code, said) in [
            (5_000_i64, "JPY", "5000"),
            (5_000, " jpy ", "5000"),
            (1_250, "KWD", "1.250"),
            (1_000, "IQD", "1.000"),
            (12_345, "CLF", "1.2345"),
            (490_000, "HUF", "4900.00"),
            (2_505, "usd", "25.05"),
            (2_500, "", "25.00"),
            (7, "KWD", "0.007"),
            (0, "EUR", "0.00"),
            (-50, "EUR", "-0.50"),
            (-5, "JPY", "-5"),
            (i64::MIN, "EUR", "-92233720368547758.08"),
        ] {
            assert_eq!(minor_decimal(minor, code), said, "{minor} {code:?}");
        }
        assert_eq!(minor_decimal(u64::MAX, "JPY"), u64::MAX.to_string());
        // More places than a `u128` holds: still a decimal, never a panic.
        assert_eq!(decimal(7, 39), format!("0.{}7", "0".repeat(38)));
        assert_eq!(decimal(i128::MIN, 38), "-1.70141183460469231731687303715884105728");
    }
}
