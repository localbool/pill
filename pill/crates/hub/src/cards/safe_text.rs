//! Text an iMessage card's bubble may carry (`card_safe_text`): kept with
//! the channel protocol (`pill_plugin::card_text`, PC-4) so the hub, which
//! lays a card's bubble out, and the plugins that send app cards, which
//! clean what they are given again, share one sanitizer.

pub use pill_plugin::card_text::{card_layout, card_safe_text, CardText, BLANK_CAPTION};
