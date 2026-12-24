//! Guides G1: the e-commerce and supply chain operations pack (`ecom.*`),
//! distilled from the approved Section 4 blueprint (`niches/ecommerce-ops`).
//! Every bulk price or stock change and every external action stays behind
//! its own Inbox Ask, bound to a row-level before and after.

use crate::workflow_guides::{GuideScope, WorkflowGuide};

pub const GUIDES: &[WorkflowGuide] = &[
    WorkflowGuide {
        id: "ecom.catalog-channels",
        title: "Multi-channel catalog and SKU mapping",
        scope: GuideScope::Project,
        when: "Mapping SKUs and variants across Shopify, Amazon, Etsy or TikTok",
        keywords: &["sku mapping", "sku variant mapping", "product catalog", "catalog feed", "shopify", "woocommerce", "amazon seller", "seller central", "etsy", "tiktok shop", "asin", "gtin", "marketplace listing"],
        veto_terms: &["endpoint", "react component", "react app", "react native", "component in react", "page in react", "form in react", "view in react", "screen in react", "react hook", "react query", "react state", "widget", "email template"],
        body: "## Multi-channel catalog and SKU mapping\n\
1. **Keep identity exact.** Preserve leading zeros, units, bundle definitions and locale in SKUs and GTINs; treat them as text, never as numbers.\n\
2. **Map one canonical variant** to each channel's identity: Shopify variant, inventory item and location; WooCommerce parent and variation; Amazon seller SKU per marketplace, apart from the ASIN; Etsy variation offering; TikTok Shop shop, category and warehouse.\n\
3. **Quarantine collisions.** Two products on one channel ID, or one variant on two, go to a review list; never merge them silently.\n\
4. **Check content.** Imagery, claims, required attributes and price floors per market and currency.\n\
5. **Draft changes** as a per-market before and after diff with totals and exclusions. A bulk price or stock change needs an Inbox Ask bound to that diff.\n\
6. **Validate one sample** per channel schema first, then publish in batches.\n\
7. **Poll feed rejects** and verify the published state, not the submission receipt.\n\n\
Report applied, skipped, failed and unknown rows with their reasons, and stop on a conflict or partial failure until it is reconciled.",
    },
    WorkflowGuide {
        id: "ecom.forecast-po",
        title: "Demand forecast and purchase orders",
        scope: GuideScope::Project,
        when: "Forecasting demand and reorder points or drafting purchase orders",
        keywords: &["demand forecast", "reorder point", "safety stock", "stockout", "replenishment", "inbound stock", "purchase order", "supplier quote", "supplier bid", "moq"],
        veto_terms: &["endpoint", "react component", "react app", "react native", "component in react", "page in react", "form in react", "view in react", "screen in react", "react hook", "react query", "react state", "widget", "email template", "pdf export"],
        body: "## Demand forecast and purchase orders\n\
**Forecast**\n\
1. Estimate demand per in-stock selling day; mark stockout days, promotions and seasonality.\n\
2. Compare a trailing and a seasonal forecast by rolling bias and absolute error; use manual ranges at a cold start.\n\
3. Subtract committed orders once, and place confirmed receipts on their arrival dates, not today.\n\
4. Reorder point = daily demand × lead days + safety stock: 4/day × 10 + 12 = 52. Free 30 plus 8 due on day 3 gives a position of 38, short before day 10. With seven review days the target is 80, the gap 42, and the buy 48 at a minimum of 24 and packs of 12. Zero gap, zero buy.\n\
5. Limit kits by shared components, not channel totals, and compare a transfer with an expedite for the earliest gap.\n\n\
**Purchasing**\n\
1. Normalize bids for FX date, freight terms, duty, yield, capacity, promise, payment terms and expiry: 48 × $10 + $48 = $528 against 60 × $9 + $90 = $630, with the excess shown.\n\
2. Draft the PO with supplier, destination, quantities, dates, currency and ceiling. Issuing and paying are separate approvals.\n\
3. Deduplicate receipt IDs, then match PO, receiving slip, inspection and invoice by line: 48 ordered and billed, 42 received with 2 damaged means 40 sellable, 2 quarantined, 6 missing and 8 billed beyond accepted. Hold for a credit or replacement.",
    },
    WorkflowGuide {
        id: "ecom.fulfillment-dispatch",
        title: "Order dispatch and carrier exceptions",
        scope: GuideScope::Project,
        when: "Clearing unshipped orders, split parcels or carrier tracking exceptions",
        keywords: &["fulfillment", "unshipped", "parcel", "carrier", "3pl", "shipbob", "shipstation", "shippo", "shipping label", "tracking number", "missed scan", "split shipment", "dispatch exception", "carrier exception"],
        veto_terms: &["endpoint", "react component", "react app", "react native", "component in react", "page in react", "form in react", "view in react", "screen in react", "react hook", "react query", "react state", "widget", "email template"],
        body: "## Order dispatch and carrier exceptions\n\
1. **Before cutoff**, check payment, fraud holds, cancellations, address problems and allocations for every unshipped line.\n\
2. **One owner per unit.** Each unit is fulfilled by exactly one location or 3PL; split by quantity, never by duplicating the order.\n\
3. **Warehouse acceptance first.** Reconcile what the warehouse accepted before rerouting, or the same unit ships twice.\n\
4. **Rates before labels.** Compare carrier rates and promises, then buy the label; buying a label is a spend.\n\
5. **Label ≠ first scan ≠ delivery.** Track each state on its own, and flag labels with no first scan after the carrier's window.\n\
6. **Exceptions.** Reconcile voided labels, partial deliveries, returns to sender and late events. Investigate with the carrier; never reship automatically.\n\
7. **Customer updates** are drafts approved one send at a time, with the tracking link and a realistic date.\n\n\
Report per order: units, parcels, carrier states with their times, and each open exception with its owner and next check.",
    },
    WorkflowGuide {
        id: "ecom.returns-disputes",
        title: "Returns, RMAs and chargeback disputes",
        scope: GuideScope::Project,
        when: "Processing RMA returns, restocking or answering chargeback disputes",
        keywords: &["rma", "product return", "restock", "chargeback", "chargeback dispute", "dispute evidence", "dispute deadline"],
        veto_terms: &["endpoint", "react component", "react app", "react native", "component in react", "page in react", "form in react", "view in react", "screen in react", "react hook", "react query", "react state", "widget", "email template"],
        body: "## Returns, RMAs and chargeback disputes\n\
**Returns**\n\
1. Check the return policy, the order, prior credits and any active dispute before authorizing.\n\
2. Authorize the RMA, then inspect, then decide the disposition. Only accepted, sellable units go back to stock; damaged units go to quarantine.\n\
3. Reserve an exchange unit separately: an exchange is not a restock.\n\
4. Refund at most what was captured, less what was refunded or is pending, in the same currency. Block a refund while a dispute is open on the charge.\n\n\
**Chargeback disputes**\n\
1. Note the reason code, amount and response deadline, and work back from the deadline.\n\
2. Assemble the order, the policy as it stood at purchase, tracking and delivery proof, and redacted correspondence.\n\
3. Have someone else review the bundle before the final submission; it is usually one-shot.\n\
4. Accepting a dispute and refunding the same charge pays twice: choose one.\n\n\
Report each RMA and dispute with its state, amounts in minor units, deadline and owner. Customer messages and dispute submissions each go through their own Inbox Ask.",
    },
    WorkflowGuide {
        id: "ecom.margins-reviews",
        title: "Landed margins and product reviews",
        scope: GuideScope::Project,
        when: "Working out landed cost and margins, or triaging product reviews",
        keywords: &["landed cost", "contribution margin", "gross margin", "margin floor", "customer review", "product star rating", "review gating", "lot defect rate", "ugc", "ugc license"],
        veto_terms: &["code review", "pull request", "pr review", "design review", "endpoint", "react component", "react app", "react native", "component in react", "page in react", "form in react", "view in react", "screen in react", "react hook", "react query", "react state", "widget", "email template"],
        body: "## Landed margins and product reviews\n\
**Landed cost.** Allocate freight, duty and brokerage by weight, value or units, and reconcile leftover minor units. Use dated FX and leave out recoverable taxes: (100 × $10 + $200 freight + $100 duty) / 100 = $13 landed.\n\n\
**Margins.** A $30 price less a $3 discount is $27 net of tax. Gross is $14 (51.85%); less $4 outbound shipping and $1 of fees, contribution is $9 (33.33%) before ads. A 25% contribution floor on $18 of unit costs (landed, shipping and fees) needs $18 / 0.75 = $24 net. Recompute variable fees, discount stacking, returns and rounding per market. Missing cost or zero net means no percentage and no price recommendation.\n\n\
**Reviews.** Deduplicate by source review; group by variant, lot and period; compare defects with delivered units and show the sample size and unmapped rows. Draft replies only. UGC needs evidence of the asset, permitted use, channel, expiry and revocation. No fabricated reviews and no review gating.\n\n\
**Changes.** A price change goes out as a row-level before and after diff with its own Inbox Ask; text in a message never approves it.",
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow_guides::{match_in, shipped, validate_guides, BODY_MOST};

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// The G1 guide a project's turn is cued, if any: weighed over the G1
    /// packs alone, so a later wave's guides never change the answer.
    fn cued(query: &str) -> Option<&'static str> {
        match_in(&crate::workflow_guides::packs::g1(), query, false, &never).map(|g| g.id)
    }

    /// Whether only `id` of the G1 packs fits `query`, and never at Home.
    fn only(query: &str, id: &str) -> bool {
        let g1 = crate::workflow_guides::packs::g1();
        match_in(&g1, query, false, &|g: &WorkflowGuide| g.id == id).is_none() && match_in(&g1, query, true, &never).is_none()
    }

    const FITS: &[(&str, &str)] = &[
        ("Map our Shopify SKUs to the Etsy listings", "ecom.catalog-channels"),
        ("Fix the SKU variant mapping in the product catalog feed for TikTok Shop", "ecom.catalog-channels"),
        ("Work out the reorder point and safety stock for the blue mugs", "ecom.forecast-po"),
        ("Draft a purchase order from the cheaper supplier quote", "ecom.forecast-po"),
        ("Which unshipped orders missed the carrier cutoff, and which parcels have no first scan?", "ecom.fulfillment-dispatch"),
        ("Chase the missed scan on the ShipBob split shipment", "ecom.fulfillment-dispatch"),
        ("Process the RMA and decide what to restock", "ecom.returns-disputes"),
        ("Assemble the dispute evidence for the chargeback before the deadline", "ecom.returns-disputes"),
        ("Compute the landed cost and contribution margin for the new kettle", "ecom.margins-reviews"),
        ("Group the customer reviews by lot and check the lot defect rate", "ecom.margins-reviews"),
        // Guides G1 Review 2 P2-1: precise phrases restored.
        ("Handle the carrier exception on order 1042", "ecom.fulfillment-dispatch"),
        ("Respond to the chargeback dispute from Visa", "ecom.returns-disputes"),
        ("Get a UGC license for the customer photos", "ecom.margins-reviews"),
    ];

    #[test]
    fn the_pack_is_valid_project_scoped_and_shipped() {
        assert_eq!(validate_guides(GUIDES), Ok(()));
        assert_eq!(GUIDES.len(), 5);
        for g in GUIDES {
            assert!(g.id.starts_with("ecom."), "{}", g.id);
            assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
            assert!((950..=1850).contains(&g.body.len()) && g.body.len() <= BODY_MOST, "{}: {} bytes", g.id, g.body.len());
            assert!(shipped().contains(g), "{} ships", g.id);
        }
    }

    #[test]
    fn each_guide_is_cued_by_its_own_work_alone_and_never_at_home() {
        for g in GUIDES {
            assert!(FITS.iter().any(|(_, id)| *id == g.id), "{} has a positive trigger", g.id);
        }
        for (query, id) in FITS {
            assert_eq!(cued(query), Some(*id), "{query}");
            assert!(only(query, id), "only {id}, never at Home: {query}");
            assert!(match_in(shipped(), query, false, &never).is_some(), "shipped: {query}");
        }
    }

    /// Words commerce shares with code (a CSS margin, a Rust `return`, a
    /// list reorder, an enum variant), building software for commerce, and
    /// a code review never read as commerce work.
    #[test]
    fn words_shared_with_code_and_commerce_software_cue_nothing() {
        for quiet in [
            "Add a CSS margin to the sidebar",
            "Return the label from this function",
            "Reorder the list items by date",
            "Show the weather forecast widget",
            "Open the Shopify manifest",
            "Fix the carrier pigeon joke in the README",
            "Fix the enum variant mapping in the serializer",
            "Reorder the forecast cards on the dashboard",
            "Build a star rating component in React",
            "Track the defect rate per release",
            "What are Pill's unit economics per seat?",
            "Add a restocking fee and a restock button",
            "Build the product catalog page in React",
            "Add a purchase order PDF export",
            "Add the tracking number to the order confirmation email template",
        ] {
            assert_eq!(cued(quiet), None, "{quiet}");
        }
        assert_eq!(cued("Code review of the customer review widget and its star rating"), None);
    }
}
