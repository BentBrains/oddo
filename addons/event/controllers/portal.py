from datetime import datetime

from odoo import _
from odoo.addons.portal.controllers.portal import CustomerPortal, pager as portal_pager
from odoo.fields import Domain
from odoo.http import request, route


class EventPortal(CustomerPortal):

    @route(['/my/events',
            '/my/events/page/<int:page>',
            ], type='http', auth='user', website=True)
    def portal_my_events(self, page=1, filterby=None, sortby=None, **kwargs):
        values = self._prepare_portal_layout_values()
        Registration = request.env['event.registration']
        domain = self._prepare_event_registrations_domain()

        # Filter
        searchbar_filters = {
            'all': {'label': _("All"), 'domain': []},
            'upcoming': {'label': _("Upcoming"), 'domain': [('event_begin_date', '>=', datetime.today())]},
            'past': {'label': _("Past"), 'domain': [('event_begin_date', '<', datetime.today())]},
        }
        if not filterby:
            filterby = 'upcoming'
        domain = Domain.AND([domain, searchbar_filters[filterby]['domain']])

        # Sort
        searchbar_sortings = {
            'date_begin': {'label': _('Date'), 'order': 'event_begin_date'},
            'name': {'label': _('Attendee'), 'order': 'name'},
            'state': {'label': _('Status'), 'order': 'state'},
        }
        if not sortby:
            sortby = 'date_begin'
        sort_order = searchbar_sortings[sortby]['order']

        # Pager
        registration_count = Registration.search_count(domain)
        pager = portal_pager(
            url="/my/events",
            url_args={'filterby': filterby, 'sortby': sortby},
            total=registration_count,
            page=page,
            step=self._items_per_page
        )

        registrations = Registration.search(domain, order=sort_order, limit=self._items_per_page, offset=pager['offset'])
        values.update({
            'default_url': '/my/events',
            'registrations': registrations,
            'page_name': 'event',
            'pager': pager,
            'filterby': filterby,
            'sortby': sortby,
            'searchbar_filters': searchbar_filters,
            'searchbar_sortings': searchbar_sortings,
        })
        return request.render("event.portal_my_events", values)

    def _prepare_event_registrations_domain(self):
        user = request.env.user
        return ['|', ('email', '=', user.email), ('partner_id', '=', user.partner_id.id)]

    def _prepare_home_portal_values(self, counters):
        values = super()._prepare_home_portal_values(counters)
        Registration = request.env['event.registration']
        if 'event_registration_count' in counters:
            values['event_registration_count'] = (
                Registration.search_count(self._prepare_event_registrations_domain())
                if Registration.has_access('read')
                else 0
            )
        return values
