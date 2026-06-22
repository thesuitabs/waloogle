#[test_only]
module waloogle::waloogle_tests;

use sui::coin;
use sui::sui::SUI;
use sui::test_scenario as ts;
use std::unit_test::assert_eq;
use waloogle::waloogle::{AdminCap, WaloogleIndex, Boost};

// Test addresses
const ADMIN:   address = @0xA;
const BOOSTER: address = @0xB;
const SITE_ID: address = @0xC; // used as a fake site object ID

// ── Test: update_index ────────────────────────────────────────────────────────

#[test]
fun test_update_index() {
    let mut scenario = ts::begin(ADMIN);

    // Publish package
    ts::next_tx(&mut scenario, ADMIN);
    {
        waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario));
    };

    // Admin updates the index
    ts::next_tx(&mut scenario, ADMIN);
    {
        let cap = ts::take_from_sender<AdminCap>(&scenario);
        let mut index = ts::take_shared<WaloogleIndex>(&scenario);

        let blob_id = b"test_blob_id_base64url";
        waloogle::waloogle::update_index(&cap, &mut index, blob_id, 172, ts::ctx(&mut scenario));

        assert_eq!(waloogle::waloogle::index_blob_id(&index), blob_id);

        ts::return_to_sender(&scenario, cap);
        ts::return_shared(index);
    };

    ts::end(scenario);
}

// ── Test: boost_site — correct payment ────────────────────────────────────────

#[test]
fun test_boost_site_success() {
    let mut scenario = ts::begin(ADMIN);

    ts::next_tx(&mut scenario, ADMIN);
    { waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario)); };

    // Booster pays for 5 epochs (5 SUI)
    ts::next_tx(&mut scenario, BOOSTER);
    {
        let site_id = object::id_from_address(SITE_ID);
        let epochs = 5;
        let payment_amount = epochs * waloogle::waloogle::min_mist_per_epoch();
        let payment = coin::mint_for_testing<SUI>(payment_amount, ts::ctx(&mut scenario));

        waloogle::waloogle::boost_site(site_id, epochs, payment, ts::ctx(&mut scenario));
    };

    // Booster should now own a Boost object
    ts::next_tx(&mut scenario, BOOSTER);
    {
        let boost = ts::take_from_sender<Boost>(&scenario);
        let site_id = object::id_from_address(SITE_ID);

        assert_eq!(waloogle::waloogle::boosted_site(&boost), site_id);
        assert!(waloogle::waloogle::is_active(&boost, ts::ctx(&mut scenario)));

        ts::return_to_sender(&scenario, boost);
    };

    ts::end(scenario);
}

// ── Test: boost_site — overpayment returns change ─────────────────────────────

#[test]
fun test_boost_site_change_returned() {
    let mut scenario = ts::begin(ADMIN);

    ts::next_tx(&mut scenario, ADMIN);
    { waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario)); };

    ts::next_tx(&mut scenario, BOOSTER);
    {
        let site_id = object::id_from_address(SITE_ID);
        let epochs = 1;
        // Pay 5 SUI but only 1 is required
        let payment = coin::mint_for_testing<SUI>(5_000_000_000, ts::ctx(&mut scenario));
        waloogle::waloogle::boost_site(site_id, epochs, payment, ts::ctx(&mut scenario));
    };

    // Booster should have received 4 SUI change back
    ts::next_tx(&mut scenario, BOOSTER);
    {
        // The change coin is in booster's account
        let change = ts::take_from_sender<coin::Coin<SUI>>(&scenario);
        assert_eq!(coin::value(&change), 4_000_000_000);
        ts::return_to_sender(&scenario, change);
    };

    ts::end(scenario);
}

// ── Test: boost_site — insufficient payment aborts ───────────────────────────

#[test]
#[expected_failure(abort_code = 1, location = waloogle::waloogle)] // E_INSUFFICIENT_PAYMENT
fun test_boost_site_insufficient_payment() {
    let mut scenario = ts::begin(ADMIN);

    ts::next_tx(&mut scenario, ADMIN);
    { waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario)); };

    ts::next_tx(&mut scenario, BOOSTER);
    {
        let site_id = object::id_from_address(SITE_ID);
        // Only send 0.5 SUI for 1 epoch (need 1 SUI)
        let payment = coin::mint_for_testing<SUI>(500_000_000, ts::ctx(&mut scenario));
        waloogle::waloogle::boost_site(site_id, 1, payment, ts::ctx(&mut scenario));
    };

    ts::end(scenario);
}

// ── Test: boost_site — zero epochs aborts ────────────────────────────────────

#[test]
#[expected_failure(abort_code = 0, location = waloogle::waloogle)] // E_ZERO_EPOCHS
fun test_boost_zero_epochs() {
    let mut scenario = ts::begin(ADMIN);

    ts::next_tx(&mut scenario, ADMIN);
    { waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario)); };

    ts::next_tx(&mut scenario, BOOSTER);
    {
        let site_id = object::id_from_address(SITE_ID);
        let payment = coin::mint_for_testing<SUI>(1_000_000_000, ts::ctx(&mut scenario));
        waloogle::waloogle::boost_site(site_id, 0, payment, ts::ctx(&mut scenario));
    };

    ts::end(scenario);
}

// ── Test: update_index — empty blob ID aborts ─────────────────────────────────

#[test]
#[expected_failure(abort_code = 2, location = waloogle::waloogle)] // E_EMPTY_BLOB_ID
fun test_update_index_empty_blob_id() {
    let mut scenario = ts::begin(ADMIN);

    ts::next_tx(&mut scenario, ADMIN);
    { waloogle::waloogle::init_for_testing(ts::ctx(&mut scenario)); };

    ts::next_tx(&mut scenario, ADMIN);
    {
        let cap = ts::take_from_sender<AdminCap>(&scenario);
        let mut index = ts::take_shared<WaloogleIndex>(&scenario);
        waloogle::waloogle::update_index(&cap, &mut index, vector[], 0, ts::ctx(&mut scenario));
        ts::return_to_sender(&scenario, cap);
        ts::return_shared(index);
    };

    ts::end(scenario);
}
