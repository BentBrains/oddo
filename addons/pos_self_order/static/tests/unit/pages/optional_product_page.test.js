import { test, expect } from "@odoo/hoot";
import { mountWithCleanup, patchWithCleanup } from "@web/../tests/web_test_helpers";
import { OptionalProductPage } from "@pos_self_order/app/pages/optional_product_page/optional_product_page";
import { setupSelfPosEnv } from "../utils";
import { definePosSelfModels } from "../data/generate_model_definitions";
import { animationFrame, click } from "@odoo/hoot-dom";
import * as Utils from "../ui_utils";
import { ConfirmationPage } from "@pos_self_order/app/pages/confirmation_page/confirmation_page";

definePosSelfModels();

test("optionalProducts and isOptionalProductSelected", async () => {
    const store = await setupSelfPosEnv();
    store.computeAvailableCategories();
    const models = store.models;
    const product = models["product.template"].get(5);
    product.update({ pos_optional_product_ids: [8, 10] });

    const comp = await mountWithCleanup(OptionalProductPage, {
        props: { productTemplate: product },
    });
    expect(comp.optionalProducts).toHaveLength(2);
    expect(Boolean(comp.showQtyButtons)).toBe(false);
    expect(comp.isOptionalProductSelected).toBe(false);

    await click("span:text('Wood chair')");
    await animationFrame();
    expect(comp.isOptionalProductSelected).toBe(true);
});

test("optional product UI behavior for self-order", async () => {
    const store = await setupSelfPosEnv();
    store.config.use_presets = false;
    const order = store.currentOrder;
    const product = store.models["product.template"].get(5);
    product.pos_optional_product_ids = [51, 17, 23]; // 'Cake' (Product with Attribute), 'Product combo (no upsell)', 'Fries'

    Utils.clickBtn("Order Now");
    await Utils.page.isProductList();
    await Utils.clickProduct("Test");
    await Utils.page.isOptionalProduct();
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0].product_id.id).toBe(5);
    order.access_token = "TEST_TOKEN";

    await Utils.hasBtn("No Thanks");
    await Utils.clickProduct("Fries");
    Utils.expectProductCardQty("Fries", 1);
    expect(order.lines).toHaveLength(2);
    await Utils.hasBtn("Continue");
    await Utils.clickProduct("Fries");
    Utils.expectProductCardQty("Fries", 2);

    await Utils.clickProduct("Cake");
    await Utils.page.isProduct();
    await Utils.setupAttribute([{ name: "Flavor", value: "Vanilla" }]);

    await Utils.page.isProductList();
    await Utils.clickProduct("Test");
    await Utils.clickProduct("Product combo (no upsell)");
    await Utils.page.isCombo();
    await Utils.setupCombo([{ product: "Steel Chair" }, { product: "Wood desk", qty: 2 }]);

    await Utils.clickBtn("Checkout");
    await Utils.confirmCart(
        [
            { productName: "Test", qty: 2, price: "230.00" },
            { productName: "Fries", qty: 2, price: "10.00" },
            { productName: "Cake", attributes: ["Flavor: Vanilla"] },
            {
                productName: "Product combo (no upsell)",
                combos: ["Steel chair", "Wood desk", "Wood desk"],
                qty: 1,
                price: "981.25",
            },
        ],
        "1,236.25"
    );
    await Utils.clickBtn("Order");
    patchWithCleanup(ConfirmationPage.prototype, { async printOrderChanges() {} });
    await Utils.page.isConfirmation();
    await Utils.clickBtn("Close");
    await Utils.page.isLanding();
});
