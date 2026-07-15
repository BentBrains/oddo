import { registry } from "@web/core/registry";
import * as ChromePos from "@point_of_sale/../tests/pos/tours/utils/chrome_util";
import * as ChromeRestaurant from "@pos_restaurant/../tests/tours/utils/chrome";
import * as Dialog from "@point_of_sale/../tests/generic_helpers/dialog_util";
import * as FloorScreen from "@pos_restaurant/../tests/tours/utils/floor_screen_util";
import * as Order from "@point_of_sale/../tests/generic_helpers/order_widget_util";
import * as PaymentScreen from "@point_of_sale/../tests/pos/tours/utils/payment_screen_util";
import * as FeedbackScreen from "@point_of_sale/../tests/pos/tours/utils/feedback_screen_util";
import * as TicketScreen from "@point_of_sale/../tests/pos/tours/utils/ticket_screen_util";
import * as ProductScreenPos from "@point_of_sale/../tests/pos/tours/utils/product_screen_util";
import * as ProductScreenResto from "@pos_restaurant/../tests/tours/utils/product_screen_util";
import { inLeftSide } from "@point_of_sale/../tests/pos/tours/utils/common";
const Chrome = { ...ChromePos, ...ChromeRestaurant };
const ProductScreen = { ...ProductScreenPos, ...ProductScreenResto };

function serviceFeeIsLastLine() {
    return {
        content: "the service fee is the last orderline of the order",
        trigger: `.order-container .orderline:last:has(.product-name:contains("Service Fee"))`,
    };
}

registry.category("web_tour.tours").add("ServiceFeeTour", {
    steps: () =>
        [
            Chrome.startPoS(),
            Dialog.confirm("Open Register"),

            // Test fixed amount service charge
            FloorScreen.clickTable("5"),
            Chrome.isTabActive("5"),
            ProductScreen.clickDisplayedProduct("Coca-Cola"),
            ProductScreen.orderlineIsToOrder("Coca-Cola"),
            Order.hasServiceFee("10"), // Service fee should not change when adding a product with fixed amount.
            ProductScreen.totalAmountIs("12.20"),

            // Test percentage service fee
            ProductScreen.selectPreset("Fixed", "Percentage before discount"),

            Order.hasServiceFee("0.22"), // Service fee should be 10% of 2.20
            ProductScreen.totalAmountIs("2.42"),

            ProductScreen.clickDisplayedProduct("Bruschetta"),
            Order.hasServiceFee("1.07"), // Service fee should be 10% of 10.70 (2.20 + 8.50)
            ProductScreen.totalAmountIs("11.77"),

            // Test percentage service fee based on order total before discount
            inLeftSide([...ProductScreen.addDiscount("10")]),
            Order.hasServiceFee("1.07"), // Service fee should still be 10% of 10.70 because it's based on order total before discount
            ProductScreen.totalAmountIs("11.77"),

            // Test percentage service fee based on order total after discount
            ProductScreen.selectPreset("Percentage before discount", "Percentage after discount"),
            Order.hasServiceFee("0.99"), // Service fee is (2.20 + 8.50 * 0.9) * 10% = 0.99
            ProductScreen.totalAmountIs("10.84"),
        ].flat(),
});

registry.category("web_tour.tours").add("ServiceFeeQuantityTour", {
    steps: () =>
        [
            Chrome.startPoS(),
            Dialog.confirm("Open Register"),

            // A fixed fee is a per-unit amount: editing its quantity must scale
            // it exactly, even though it inherits the product's 15% tax.
            FloorScreen.clickTable("5"),
            Chrome.isTabActive("5"),
            ProductScreen.clickDisplayedProduct("Taxed Dish"),
            Order.hasServiceFee("2.00"), // Fixed $2 fee (tax included) at quantity 1.

            // Set the service fee quantity to 5 -> it must become exactly $10.00,
            // not 9.99 (the bug: 5 x a rounded per-unit price).
            ProductScreen.clickLine("Service Fee", "1"),
            ProductScreen.clickNumpad("5"),
            Order.hasServiceFee("10.00"),
        ].flat(),
});

registry.category("web_tour.tours").add("ServiceFeeCourseTour", {
    steps: () =>
        [
            Chrome.startPoS(),
            Dialog.confirm("Open Register"),

            FloorScreen.clickTable("5"),
            Chrome.isTabActive("5"),

            // Order a product: a service fee is added at the bottom.
            ProductScreen.clickDisplayedProduct("Coca-Cola"),
            Order.hasServiceFee("10"),
            serviceFeeIsLastLine(),

            // Splitting the order into courses must not leave the fee stranded
            // in the first course: it belongs at the bottom of the last one.
            ProductScreen.addCourse(),
            ProductScreen.clickDisplayedProduct("Bruschetta"),
            Order.hasServiceFee("10"),
            serviceFeeIsLastLine(),

            // Adding yet another course keeps the fee at the very bottom.
            ProductScreen.addCourse(),
            ProductScreen.clickDisplayedProduct("Fanta"),
            Order.hasServiceFee("10"),
            serviceFeeIsLastLine(),
        ].flat(),
});

registry.category("web_tour.tours").add("ServiceFeeRefundTour", {
    steps: () =>
        [
            Chrome.startPoS(),
            Dialog.confirm("Open Register"),

            // Order two products with a 10% service fee, then pay.
            FloorScreen.clickTable("2"),
            ProductScreen.clickDisplayedProduct("Coca-Cola"),
            ProductScreen.clickDisplayedProduct("Bruschetta"),
            Order.hasServiceFee("1.07"), // 10% of 10.70.
            ProductScreen.totalAmountIs("11.77"),
            ProductScreen.clickPayButton(false),
            PaymentScreen.clickPaymentMethod("Cash"),
            PaymentScreen.clickValidate(),
            FeedbackScreen.clickNextOrder(),

            // Partially refund one product. The refund order has no preset of its
            // own, yet the fee must be given back in proportion to the goods being
            // returned: 10% of the refunded Coca-Cola (2.20), not the whole fee.
            FloorScreen.clickTable("4"),
            ProductScreen.orderIsEmpty(),
            ...ProductScreen.clickRefund(),
            TicketScreen.selectOrder("001"),
            // The service fee cannot be selected for refund on its own: it is
            // refunded automatically. Clicking it must warn instead of adding it
            // as a refund line (which would subtract the fee twice).
            {
                content: "try to select the service fee line for refund",
                trigger: '.ticket-screen .orderline:has(.product-name:contains("Service Fee"))',
                run: "click",
            },
            Dialog.is({ title: "Service fee" }),
            Dialog.confirm(),
            inLeftSide(Order.hasLine({ productName: "Coca-Cola", withClass: ".selected" })),
            ProductScreen.clickNumpad("1"),
            TicketScreen.toRefundTextContains("1"),
            TicketScreen.confirmRefund(),
            PaymentScreen.isShown(),
            PaymentScreen.clickBack(),
            ProductScreen.isShown(),
            Order.hasServiceFee("0.22"), // 10% of the refunded 2.20.
            ProductScreen.totalAmountIs("-2.42"),
            ...Chrome.waitForOrdersSync(),
            ProductScreen.clickPayButton(),
            PaymentScreen.clickPaymentMethod("Cash"),
            PaymentScreen.clickValidate(),
            FeedbackScreen.isShown(),
        ].flat(),
});

registry.category("web_tour.tours").add("ServiceFeeFixedRefundTour", {
    steps: () =>
        [
            Chrome.startPoS(),
            Dialog.confirm("Open Register"),

            // Order a product with a fixed $10 service fee, then pay.
            FloorScreen.clickTable("2"),
            ProductScreen.clickDisplayedProduct("Coca-Cola"),
            Order.hasServiceFee("10.00"),
            ProductScreen.totalAmountIs("12.20"),
            ProductScreen.clickPayButton(false),
            PaymentScreen.clickPaymentMethod("Cash"),
            PaymentScreen.clickValidate(),
            FeedbackScreen.clickNextOrder(),

            // Fully refund the order. A flat fee ignores the basket sign, so it
            // would be charged again on the refund; it must instead be given back
            // in full (-$10), not added.
            FloorScreen.clickTable("4"),
            ProductScreen.orderIsEmpty(),
            ...ProductScreen.clickRefund(),
            TicketScreen.selectOrder("001"),
            inLeftSide(Order.hasLine({ productName: "Coca-Cola", withClass: ".selected" })),
            ProductScreen.clickNumpad("1"),
            TicketScreen.toRefundTextContains("1"),
            TicketScreen.confirmRefund(),
            PaymentScreen.isShown(),
            PaymentScreen.clickBack(),
            ProductScreen.isShown(),
            Order.hasServiceFee("10.00"), // Given back in full: shown as -10.00.
            ProductScreen.totalAmountIs("-12.20"),
            ...Chrome.waitForOrdersSync(),
            ProductScreen.clickPayButton(),
            PaymentScreen.clickPaymentMethod("Cash"),
            PaymentScreen.clickValidate(),
            FeedbackScreen.isShown(),
        ].flat(),
});
