from odoo.addons.event.controllers.portal import EventPortal
from odoo.fields import Domain
from odoo.http import request


class WebsiteEventPortal(EventPortal):

    def _prepare_event_registrations_domain(self):
        domain = super()._prepare_event_registrations_domain()
        return Domain.OR([
            domain,
            [('sale_order_id.partner_id', '=', request.env.user.partner_id.id)]
        ])
