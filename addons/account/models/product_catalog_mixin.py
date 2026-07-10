# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import models
from odoo.exceptions import ValidationError
from odoo.fields import Command


class ProductCatalogMixin(models.AbstractModel):
    _inherit = 'product.catalog.mixin'

    def _has_sections(self) -> bool:
        """Determine whether this model handles (sub)sections.

        Must be overridden to enable (sub)sections update in the catalog.
        """
        return False

    def _get_action_add_from_catalog_extra_context(self):
        res = super()._get_action_add_from_catalog_extra_context()

        if self._has_sections():
            res['show_sections'] = bool(self.id)

        return res

    def _get_product_catalog_record_lines(
        self, product_ids, child_field, *, section_id=None, **kwargs
    ):
        if not self._has_sections() or section_id:
            return super()._get_product_catalog_record_lines(
                product_ids, child_field, section_id=section_id, **kwargs
            )

        # If no particular section was chosen, use the first one by default (if any).
        first_child = self[child_field][:1]
        if first_child.display_type == 'line_section':
            section_id = first_child.id

        return super()._get_product_catalog_record_lines(
            product_ids, child_field, section_id=section_id, **kwargs
        )

    def _catalog_prepare_new_line_vals(self, child_field, *args, section_id=None, **kwargs) -> dict:
        vals = super()._catalog_prepare_new_line_vals(
            child_field, *args, section_id=section_id, **kwargs
        )

        if self._has_sections():
            vals['sequence'] = self._get_new_line_sequence(child_field, section_id)

        return vals

    def create_section(self, child_field, name, *, parent_id=None, **kwargs) -> dict:  # noqa: ARG002
        """Create a new section in order.

        :param str child_field: Field name of the order's lines (e.g., 'order_line').
        :param str name: The name of the section to create.
        :param int parent_id: The id of the parent section.

        :return: A dictionary with newly created section's 'id' and 'sequence'.
        """
        self = self.with_company(self.company_id)

        if not self._has_sections():
            raise ValidationError(self.env._("This model does not support (sub)sections"))

        parent_field = self._fields[child_field].inverse_name

        lines = self[child_field].sorted('sequence')
        line_model = lines._name
        sequence = lines[-1].sequence + 1 if lines else 10
        if parent_id:
            # Insert after the last line of the parent section
            section_found = False
            for line in lines:
                if line.display_type != 'line_section':
                    continue
                if section_found:
                    sequence = line.sequence
                    break
                if line.id == parent_id:
                    section_found = True

            self[child_field] = [
                Command.update(line.id, {'sequence': line.sequence + 1})
                for line in lines.filtered_domain([('sequence', '>=', sequence)])
            ]

        section = self.env[line_model].create({
            parent_field: self.id,
            'name': name,
            'display_type': 'line_subsection' if parent_id else 'line_section',
            'sequence': sequence,
            lines._get_quantity_field(): 0,
        })

        return {
            'id': section.id,
            'sequence': section.sequence,
            'display_type': section.display_type,
            'subtotal': 0.0,
        }

    def _get_new_line_sequence(self, child_field, section_id) -> int:
        """Compute the sequence number for inserting a new line into the order.

        :param str child_field: name of the one2many field holding the catalog lines.
        :param int section_id: ID of the section line to insert after.
        :return: Computed sequence number.
        """
        lines = self[child_field].sorted('sequence')

        # Default case : insert at the end
        sequence = (lines and lines[-1].sequence + 1) or 10
        if section_id:
            # Insert after the last product of the selected section
            section_found = False
            for line in lines:
                if line.display_type not in ('line_section', 'line_subsection'):
                    continue
                if section_found:
                    sequence = line.sequence
                    break
                if line.id == section_id:
                    section_found = True
        elif section_lines := lines.filtered_domain([('display_type', '=', 'line_section')]):
            # Insert before the first section (top of the order)
            sequence = section_lines[0].sequence

        self[child_field] = [
            Command.update(line.id, {'sequence': line.sequence + 1})
            for line in lines.filtered_domain([('sequence', '>=', sequence)])
        ]

        return sequence

    def get_catalog_data(self, child_field) -> dict:
        """Return order information and sections for the product catalog.

        :param str child_field: Field name of the order's lines (e.g., 'order_line').
        :return: A dictionary containing order information and sections data.
        """

        self.ensure_one()

        return {
            "order_details": {
                "amount_untaxed": self.amount_untaxed,
                "currency_id": self.currency_id.id,
                "name": self.name,
            },
            "sections": self._get_sections(child_field),
        }

    def _get_sections(self, child_field, **kwargs) -> list[dict]:  # noqa: ARG002
        """Return section data for the product catalog display.

        :param str child_field: name of the one2many field holding the catalog lines.
        :param dict kwargs: Additional values given for inherited models.
        :return: List of section dicts with 'id', 'name', 'sequence', and 'line_count'.
        """
        self = self.with_company(self.company_id)
        lines = self[child_field]
        qty_field = lines._get_quantity_field()
        subtotal_field = lines._get_subtotal_field()

        sections = {
            False: {
                'id': False,
                'name': self.env._("No Section"),
                'sequence': lines[0].sequence - 1 if lines else 0,
                'line_count': 0,
                'subtotal': 0.0,
            }
        }
        section_id = False
        for line in lines.sorted('sequence'):
            # TODO ASK BOJE what should we do with optional (sub)sections ?
            if line.display_type in ('line_section', 'line_subsection'):
                section_id = line.id
                sections[line.id] = {
                    'id': line.id,
                    'name': line.name,
                    'sequence': line.sequence,
                    'parent_id': line.parent_id.id if line.parent_id else False,
                    'display_type': line.display_type,
                    'subtotal': 0.0,
                    'line_count': 0,
                }
            elif (
                # TODO ASK BOJE, should we count product lines not displayed in the catalog
                # in the section total (e.g. delivery line)
                line._consider_in_catalog(parent_record=self, section_id=section_id)
                and line[qty_field] > 0
                and section_id in sections
            ):
                sections[section_id]['line_count'] += 1
                sections[section_id]['subtotal'] += line[subtotal_field]

        if sections[False]['line_count'] == 0 and len(sections) != 1:
            # There are no lines outside of a section (and there are sections),
            # so there is no need to display the 'No Section' section.
            sections.pop(False)

        return sorted(sections.values(), key=lambda x: x['sequence'])

    def _get_section_lines(self, child_field, section_id=None):
        self.ensure_one()
        lines = self[child_field]
        if not section_id:
            return lines.filtered(lambda line: not line.parent_id)

        section = lines.browse(section_id)
        return lines.filtered(section._is_line_in_section)

    def resequence_sections(self, child_field, moved_section_id, new_parent_section_id, insert_before_section_sequence, **kwargs):  # noqa: ARG002
        """Resequence the order content based on the new sequence order.

        :param list sections: A list of dictionaries containing move and target sections.
        :param str child_field: name of the one2many field holding the catalog lines.
        :param dict kwargs: Additional values given for inherited models.
        :return: A dictionary containing the new sequences of all the sections of order.
        """
        order = self.with_company(self.company_id)
        lines = order[child_field].sorted('sequence')
        moved_section = lines.browse(moved_section_id)

        if not moved_section:
            return

        moved_block = lines.filtered(
            lambda line: (
                moved_section.id in {line.id, line.parent_id.id, line.parent_id.parent_id.id}
            )
        )

        block_size = len(moved_block)

        # Target position
        if insert_before_section_sequence is not None:
            target_sequence = insert_before_section_sequence
        elif new_parent_section_id:
            siblings = (
                lines.filtered(lambda line: line.parent_id.id == new_parent_section_id)
                - moved_block
            )
            if siblings:
                target_sequence = siblings[-1].sequence + 1
            else:
                target_sequence = lines.browse(new_parent_section_id).sequence + 1
        else:
            target_sequence = lines[-1].sequence + 1

        affected_lines = lines.filtered(
            lambda line: line.sequence >= target_sequence and line not in moved_block
        )

        commands = [
            Command.update(line.id, {"sequence": line.sequence + block_size})
            for line in affected_lines
        ]
        # Place moved block in new position
        commands.extend(
            Command.update(line.id, {"sequence": target_sequence + index})
            for index, line in enumerate(moved_block)
        )
        self[child_field] = commands

        order[child_field].invalidate_recordset(["parent_id"])

    def duplicate_section(self, child_field, section_id):
        """Duplicate the given section with all its children.

        :param string child_field: The field name of the lines in the order model.
        :param int section_id: The section id.
        :param int parent_id: The id of the parent section for the duplicated section.
        :rtype: dict
        :return: A dictionary with the list of sections and the id of the duplicated section.
        """
        order = self.with_company(self.company_id)
        lines = order[child_field]
        section = lines.browse(section_id)

        section_lines = (section | section._get_section_lines()).sorted("sequence")

        # If duplicating a section with children, insert the duplicated block after the last child
        # to keep them together.
        anchor = section_lines[-1]

        ordered_lines = lines.sorted(lambda line: (line.sequence, line.id))

        anchor_index = ordered_lines.ids.index(anchor.id)

        # Lines after anchor (including same sequence ones)
        lines_to_shift = ordered_lines[anchor_index + 1:]

        shift_by = len(section_lines) + 1

        # Shift existing lines
        commands = [
            Command.update(line.id, {"sequence": line.sequence + shift_by})
            for line in lines_to_shift
        ]

        # Insert duplicated block
        base_sequence = anchor.sequence + 1
        commands.extend(
            Command.create({
                **line.copy_data()[0],
                "sequence": base_sequence + i,
            })
            for i, line in enumerate(section_lines)
        )

        order[child_field] = commands
        new_lines = (order[child_field] - lines).sorted("sequence")

        return {
            "sections": order._get_sections(child_field),
            "duplicated_section_id": new_lines[0].id,
        }

    def delete_section(self, child_field, section_id):
        """Delete the given section with all its children.

        :param string child_field: The field name of the lines in the order model.
        :param int section_id: The section id.
        """
        lines = self.with_company(self.company_id)[child_field]
        section = lines.browse(section_id).exists()

        if not section:
            return

        (section | section._get_section_lines()).unlink()

    def rename_section(self, child_field, section_id, new_name):
        """Rename the given section.

        :param string child_field: The field name of the lines in the order model.
        :param int section_id: The section id.
        :param string new_name: The new name for the section.
        """
        section = self.with_company(self.company_id)[child_field].browse(section_id)
        if section:
            section.name = new_name
