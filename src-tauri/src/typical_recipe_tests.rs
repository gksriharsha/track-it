//! Typical home recipes (`tools/typical_dishes.py`): kept out of an
//! ingredient picker, which offers only foods a recipe can be made from.

use rusqlite::Connection;

use crate::family_tests::{refdb, user_db};
use crate::{db, merge_hits_shaped};

/// An ingredient picker's search (`dishes` false), or the Food screen's.
fn hits(rc: &Connection, uc: &Connection, q: &str, dishes: bool) -> Vec<i64> {
    let replaced = db::replaced_ids(rc).unwrap();
    merge_hits_shaped(rc, uc, q, vec![], &replaced, false, 40, false, dishes)
        .unwrap()
        .iter()
        .filter_map(|h| h.fdc_id)
        .collect()
}

#[test]
fn an_ingredient_picker_never_offers_a_typical_recipe() {
    let Some(rc) = refdb() else { return };
    let uc = user_db();
    for q in ["pappu", "sambar", "rice", "idli"] {
        let found = hits(&rc, &uc, q, false);
        assert!(found.iter().all(|f| *f < 100_000_000), "{q}: {found:?}");
    }
}
