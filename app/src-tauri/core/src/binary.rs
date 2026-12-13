//! Wire format: little-endian `u32 count`, `u32 0`, then six f64 columns
//! (time, open, high, low, close, volume), each `count` long. Total 8 + 48*count bytes.

use crate::Bars;

pub fn encoded_len(count: usize) -> usize {
    8 + 48 * count
}

pub fn encode(bars: &Bars) -> Vec<u8> {
    let n = bars.len();
    let mut out = Vec::with_capacity(encoded_len(n));
    out.extend_from_slice(&(n as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    for col in [
        &bars.time,
        &bars.open,
        &bars.high,
        &bars.low,
        &bars.close,
        &bars.volume,
    ] {
        for v in col.iter() {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    out
}

/// Inverse of `encode` (used by tests).
pub fn decode(bytes: &[u8]) -> Result<Bars, String> {
    if bytes.len() < 8 {
        return Err("buffer too short".into());
    }
    let n = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    if bytes.len() != encoded_len(n) {
        return Err(format!("bad length {} for count {}", bytes.len(), n));
    }
    let col = |k: usize| -> Vec<f64> {
        let start = 8 + k * n * 8;
        bytes[start..start + n * 8]
            .chunks_exact(8)
            .map(|c| f64::from_le_bytes(c.try_into().unwrap()))
            .collect()
    };
    Ok(Bars {
        time: col(0),
        open: col(1),
        high: col(2),
        low: col(3),
        close: col(4),
        volume: col(5),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_layout() {
        let mut b = Bars::default();
        b.push(1.0, 2.0, 3.0, 1.5, 2.5, 10.0);
        b.push(2.0, 2.5, 3.5, 2.0, 3.0, 20.0);
        let bytes = encode(&b);
        assert_eq!(bytes.len(), 8 + 48 * 2);
        assert_eq!(&bytes[0..4], &[2, 0, 0, 0]);
        assert_eq!(&bytes[4..8], &[0, 0, 0, 0]);
        // time column starts at 8, open column at 8 + 16
        assert_eq!(f64::from_le_bytes(bytes[8..16].try_into().unwrap()), 1.0);
        assert_eq!(f64::from_le_bytes(bytes[24..32].try_into().unwrap()), 2.0);
        assert_eq!(
            f64::from_le_bytes(bytes[8 + 5 * 16 + 8..8 + 5 * 16 + 16].try_into().unwrap()),
            20.0
        );
        assert_eq!(decode(&bytes).unwrap(), b);
    }

    #[test]
    fn empty() {
        let bytes = encode(&Bars::default());
        assert_eq!(bytes, vec![0u8; 8]);
        assert!(decode(&bytes).unwrap().is_empty());
        assert!(decode(&[1, 2, 3]).is_err());
    }
}
