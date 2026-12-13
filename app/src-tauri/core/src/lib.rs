//! backtest-core: CSV parsing, timeframe resampling, dataset store and the binary wire format.
//! No Tauri dependency, so it builds and tests anywhere.

pub mod bars;
pub mod binary;
pub mod csv;
pub mod resample;
pub mod store;
pub mod timeframe;

pub use bars::Bars;
pub use store::{DatasetInfo, Store};
pub use timeframe::Timeframe;
