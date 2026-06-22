/// Waloogle — on-chain boost registry and index pointer
///
/// Two responsibilities:
///   1. WaloogleIndex — stores the current Walrus blob ID of the search index.
///      The crawler updates this after each crawl. The frontend reads it to find
///      the latest index blob.
///
///   2. Boost — site owners pay SUI to surface their site in search results.
///      Payment goes directly to the Waloogle treasury (absurdity wallet).
///      The crawler reads active Boost objects and flags boosted sites in the index.
///
/// Deployed by the Waloogle admin wallet. AdminCap is transferred to the deployer.
/// WaloogleIndex is a shared object — readable by anyone, writable only by AdminCap holder.

#[allow(lint(public_entry), duplicate_alias, deprecated_usage, unused_field)]
module waloogle::waloogle;

use sui::coin::Coin;
use sui::event;
use sui::sui::SUI;
use sui::vec_map::{Self, VecMap};

// ── Constants ──────────────────────────────────────────────────────────────────

/// Minimum cost per epoch (~2 days on mainnet). 1 SUI = 1_000_000_000 MIST.
const MIN_MIST_PER_EPOCH: u64 = 1_000_000_000;

/// Absurdity wallet — all boost payments go here.
const TREASURY: address = @0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f;

// ── Error codes ───────────────────────────────────────────────────────────────

const E_ZERO_EPOCHS:          u64 = 0;
const E_INSUFFICIENT_PAYMENT: u64 = 1;
const E_EMPTY_BLOB_ID:        u64 = 2;

// ── Structs ───────────────────────────────────────────────────────────────────

/// Capability to update the index blob ID. Held by the Waloogle admin.
public struct AdminCap has key { id: UID }

/// Shared object — the canonical pointer to the current search index.
/// Frontend reads index_blob_id, fetches the blob from Walrus, runs search.
public struct WaloogleIndex has key {
    id: UID,
    /// Walrus blob ID of the current index.json (little-endian base64url encoded as bytes)
    index_blob_id: vector<u8>,
    /// Epoch when the index was last updated
    last_updated_epoch: u64,
    /// Total number of sites in the index
    site_count: u64,
    /// Extra metadata fields (crawler version, crawl timestamp, etc.)
    metadata: VecMap<vector<u8>, vector<u8>>,
}

/// A time-limited boost for a Walrus site.
/// Owned by the booster — they can check their active boosts.
/// The crawler queries all Boost objects and flags unexpired ones.
public struct Boost has key {
    id: UID,
    /// The Walrus Site object ID being boosted
    site_object_id: ID,
    /// Wallet that paid for the boost
    owner: address,
    /// Epoch at which the boost expires (exclusive — boost active while current_epoch < expires_epoch)
    expires_epoch: u64,
    /// Amount paid in MIST
    paid_mist: u64,
    /// Number of epochs purchased
    epochs: u64,
}

// ── Events ────────────────────────────────────────────────────────────────────

public struct BoostCreated has copy, drop {
    boost_id: ID,
    site_object_id: ID,
    owner: address,
    expires_epoch: u64,
    paid_mist: u64,
}

public struct BoostExpired has copy, drop {
    boost_id: ID,
    site_object_id: ID,
    owner: address,
}

public struct IndexUpdated has copy, drop {
    new_blob_id: vector<u8>,
    updated_at_epoch: u64,
    site_count: u64,
}

// ── Init ──────────────────────────────────────────────────────────────────────

fun init(ctx: &mut TxContext) {
    // AdminCap goes to the deployer
    transfer::transfer(
        AdminCap { id: object::new(ctx) },
        ctx.sender()
    );
    // WaloogleIndex is shared — anyone can read, only AdminCap holder can write
    transfer::share_object(WaloogleIndex {
        id: object::new(ctx),
        index_blob_id: vector[],
        last_updated_epoch: 0,
        site_count: 0,
        metadata: vec_map::empty(),
    });
}

// ── Entry functions ───────────────────────────────────────────────────────────

/// Pay to boost a Walrus site's visibility for a number of epochs.
/// Payment must be >= epochs * MIN_MIST_PER_EPOCH.
/// Excess SUI is returned to the caller.
/// All accepted payment is transferred to the Waloogle treasury.
public entry fun boost_site(
    site_object_id: ID,
    epochs: u64,
    mut payment: Coin<SUI>,
    ctx: &mut TxContext,
) {
    assert!(epochs > 0, E_ZERO_EPOCHS);

    let required_mist = epochs * MIN_MIST_PER_EPOCH;
    assert!(payment.value() >= required_mist, E_INSUFFICIENT_PAYMENT);

    // Split exact payment, return change
    let boost_payment = payment.split(required_mist, ctx);
    transfer::public_transfer(boost_payment, TREASURY);

    if (payment.value() > 0) {
        transfer::public_transfer(payment, ctx.sender());
    } else {
        payment.destroy_zero();
    };

    let expires_epoch = ctx.epoch() + epochs;
    let boost = Boost {
        id: object::new(ctx),
        site_object_id,
        owner: ctx.sender(),
        expires_epoch,
        paid_mist: required_mist,
        epochs,
    };

    event::emit(BoostCreated {
        boost_id: object::id(&boost),
        site_object_id,
        owner: ctx.sender(),
        expires_epoch,
        paid_mist: required_mist,
    });

    // Boost is owned by the caller — they can prove they boosted this site
    transfer::transfer(boost, ctx.sender());
}

/// Update the search index blob ID after a crawl.
/// Only callable by the AdminCap holder (the Waloogle crawler wallet).
public entry fun update_index(
    _: &AdminCap,
    index: &mut WaloogleIndex,
    new_blob_id: vector<u8>,
    site_count: u64,
    ctx: &TxContext,
) {
    assert!(!vector::is_empty(&new_blob_id), E_EMPTY_BLOB_ID);

    index.index_blob_id = new_blob_id;
    index.last_updated_epoch = ctx.epoch();
    index.site_count = site_count;

    event::emit(IndexUpdated {
        new_blob_id: index.index_blob_id,
        updated_at_epoch: index.last_updated_epoch,
        site_count,
    });
}

/// Set a metadata key on the index (crawler version, timestamp, etc.)
public entry fun set_metadata(
    _: &AdminCap,
    index: &mut WaloogleIndex,
    key: vector<u8>,
    value: vector<u8>,
) {
    if (vec_map::contains(&index.metadata, &key)) {
        vec_map::remove(&mut index.metadata, &key);
    };
    vec_map::insert(&mut index.metadata, key, value);
}

// ── Read functions ────────────────────────────────────────────────────────────

/// Get the current index blob ID.
public fun index_blob_id(index: &WaloogleIndex): vector<u8> {
    index.index_blob_id
}

/// Check if a boost is still active at the current epoch.
public fun is_active(boost: &Boost, ctx: &TxContext): bool {
    ctx.epoch() < boost.expires_epoch
}

/// Get epochs remaining on a boost (0 if expired).
public fun epochs_remaining(boost: &Boost, ctx: &TxContext): u64 {
    let current = ctx.epoch();
    if (current >= boost.expires_epoch) 0
    else boost.expires_epoch - current
}

/// Get the site object ID this boost applies to.
public fun boosted_site(boost: &Boost): ID {
    boost.site_object_id
}

/// Minimum cost per epoch in MIST (useful for frontend pricing display).
public fun min_mist_per_epoch(): u64 {
    MIN_MIST_PER_EPOCH
}

/// Treasury address (for display in frontend).
public fun treasury(): address {
    TREASURY
}

// ── Test helpers ──────────────────────────────────────────────────────────────

#[test_only]
public fun init_for_testing(ctx: &mut TxContext) {
    init(ctx);
}
