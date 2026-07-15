# -*- coding: utf-8 -*-
# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import _, api, Command, fields, models
from odoo.exceptions import ValidationError

from datetime import datetime, UTC
from dateutil.relativedelta import relativedelta


class ProjectTaskRecurrence(models.Model):
    _name = 'project.task.recurrence'
    _description = 'Task Recurrence'

    task_ids = fields.One2many('project.task', 'recurrence_id', copy=False)

    repeat_interval = fields.Integer(string='Repeat Every', default=1)
    repeat_unit = fields.Selection([
        ('day', 'Days'),
        ('week', 'Weeks'),
        ('month', 'Months'),
        ('year', 'Years'),
    ], default='week', export_string_translation=False)
    repeat_type = fields.Selection([
        ('forever', 'Forever'),
        ('until', 'Until'),
    ], default="forever", string="Until")
    repeat_until = fields.Date(string="End Date")

    @api.constrains('repeat_interval')
    def _check_repeat_interval(self):
        if self.filtered(lambda t: t.repeat_interval <= 0):
            raise ValidationError(_('The interval should be greater than 0'))

    @api.constrains('repeat_type', 'repeat_until')
    def _check_repeat_until_date(self):
        today = fields.Date.context_today(self)
        if self.filtered(lambda t: t.repeat_type == 'until' and t.repeat_until < today):
            raise ValidationError(_('The end date should be in the future'))

    @api.model
    def _get_recurring_fields_to_copy(self):
        return [
            'recurrence_id',
        ]

    @api.model
    def _get_recurring_fields_to_postpone(self):
        return [
            'date_deadline',
        ]

    def _get_last_task_id_per_recurrence_id(self):
        return {} if not self else {
            recurrence.id: max_task_id
            for recurrence, max_task_id in self.env['project.task'].sudo()._read_group(
                [('recurrence_id', 'in', self.ids)],
                ['recurrence_id'],
                ['id:max'],
            )
        }

    def _get_recurrence_delta(self):
        return relativedelta(**{
            f"{self.repeat_unit}s": self.repeat_interval
        })

    @api.model
    def _create_next_occurrences(self, occurrences_from):
        tasks_copy = self.env['project.task']

        def should_create_occurrence(task):
            rec = task.recurrence_id.sudo()
            return (
                rec.repeat_type != 'until' or
                not task.date_deadline or
                rec.repeat_until and
                (task.date_deadline + rec._get_recurrence_delta()).date() <= rec.repeat_until
            )

        occurrences_from = occurrences_from.filtered(should_create_occurrence)

        if occurrences_from:
            recurrence_by_task = {task: task.recurrence_id.sudo() for task in occurrences_from}
            tasks_copy = self.env['project.task'].sudo().create(
                self._create_next_occurrences_values(recurrence_by_task)
            ).sudo(False)
            occurrences_from._resolve_copied_dependencies(tasks_copy)
        return tasks_copy

    @api.model
    def _create_next_occurrences_values(self, recurrence_by_task):
        tasks = self.env['project.task'].concat(recurrence_by_task.keys())
        list_create_values = []
        list_copy_data = tasks.with_context(copy_project=True, active_test=False).sudo().copy_data()
        list_fields_to_copy = tasks._read_format(self._get_recurring_fields_to_copy())
        list_fields_to_postpone = tasks._read_format(self._get_recurring_fields_to_postpone())

        for task, copy_data, fields_to_copy, fields_to_postpone in zip(
            tasks,
            list_copy_data,
            list_fields_to_copy,
            list_fields_to_postpone
        ):
            recurrence = recurrence_by_task[task]
            fields_to_postpone.pop('id', None)
            create_values = {
                'priority': '0',
                'stage_id': task.sudo().project_id.type_ids[0].id if task.sudo().project_id.type_ids else task.stage_id.id,
                'child_ids': [Command.create(vals) for vals in self._create_next_occurrences_values({child: recurrence for child in task.child_ids})]
            }
            create_values.update({
                field: value[0] if isinstance(value, tuple) else value
                for field, value in fields_to_copy.items()
            })

            if (fields_to_postpone["date_deadline"]):
                original_task = self._get_original_task(recurrence)
                date_begin, date_deadline, planed_task_val, fields_to_postpone = self._plan_task(fields_to_postpone, original_task, recurrence)
                create_values.update(planed_task_val)
                copy_data = self._filter_non_working_employees(copy_data, original_task, task, date_begin, date_deadline)

            create_values.update({
                field: value and value + recurrence._get_recurrence_delta()
                for field, value in fields_to_postpone.items()
            })
            copy_data.update(create_values)
            list_create_values.append(copy_data)

        return list_create_values

    def _filter_non_working_employees(self, data, original_task, last_task, next_task_date_begin, next_task_date_deadline):
        '''
        Filters out all users that should not be assign to this perticular reccurent task
        and adds back in the user that should be assigned, if they weren't in the previous task.

        :param data: the data used to creat this recurent task

        :param original_task: the task that originaly started the recurrence

        :param last_task: the previous task that trigger the creation of this task

        :param next_task_date_begin: the begin datetime for this task

        :param next_task_date_deadline: the end/deadline for this task

        :return: the updated data with the correct users.
        '''
        # make search interval
        users_to_add = self.env['res.users']
        users_to_remove = self.env['res.users']
        has_begin = hasattr(self.env['project.task'], 'planned_date_begin') and next_task_date_begin
        leave_check_start = next_task_date_begin or next_task_date_deadline
        leave_check_end = next_task_date_deadline if has_begin else next_task_date_deadline + relativedelta(microseconds=1)
        leave_check_start = leave_check_start.replace(tzinfo=UTC)
        leave_check_end = leave_check_end.replace(tzinfo=UTC)

        # add back user out of vacation
        for user_id in original_task.user_ids - last_task.user_ids:
            additional_leave_domain = [] if user_id.resource_calendar_id else [('holiday_id', '!=', False)]
            if not any(user_id.resource_calendar_id._leave_intervals_batch(
                leave_check_start,
                leave_check_end,
                user_id.resource_ids._get_resources_per_tz(),
                additional_leave_domain).values()
            ):
                users_to_add += user_id

        # filter by timeoff
        for user_id in last_task.user_ids:
            additional_leave_domain = [] if user_id.resource_calendar_id else [('holiday_id', '!=', False)]
            if any(user_id.resource_calendar_id._leave_intervals_batch(
                leave_check_start,
                leave_check_end,
                user_id.resource_ids._get_resources_per_tz(),
                additional_leave_domain).values()
            ):
                users_to_remove += user_id

        # filter by invalid contract
        users_to_check = last_task.user_ids | users_to_add
        if has_begin:
            users_to_remove += self.env["hr.version"].search([
                ("employee_id.id", "in", users_to_check.employee_id.ids),
                "|",
                    ("contract_date_end", "<", next_task_date_deadline),
                    ("contract_date_start", ">", next_task_date_begin)]).employee_id.user_id
        else:
            users_to_remove += self.env["hr.version"].sudo().search([("employee_id.id", "in", users_to_check.employee_id.ids), ("contract_date_end", "<", next_task_date_deadline)]).employee_id.user_id

        data.setdefault('user_ids', [])
        data['user_ids'] += [Command.link(user_id) for user_id in users_to_add.ids]
        data['user_ids'] += [Command.unlink(user_id) for user_id in users_to_remove.ids]
        return data

    def _plan_task(self, field_data, original_task, recurrence):
        '''
        Plans the recuring task such that it doesn't fall on a weekend or global leave

        :param field_data: the time dependent fields for the new task

        :param original_task: the task that originaly started the recurrence

        :return: returns a turple with the four following values:
            - The datetime at which the task has been planned to start
            - The datetime at which the task has been planned to end
            - A dictionary containg all the planned time dependant fields in 'field_data'
            - A dictionary containg all the unused time dependent fields in 'field_data'
        '''
        new_data = {}
        has_start = hasattr(self.env['project.task'], 'planned_date_begin') and field_data['planned_date_begin']
        date_deadline = False
        date_begin = False

        recurrence_cal = False
        if (original_task.user_ids.resource_calendar_id and len(original_task.user_ids.resource_calendar_id) == 1):
            for user in original_task.user_ids:
                if not user.resource_calendar_id:
                    recurrence_cal = self.env.user.company_id.resource_calendar_id
                    break
            if not recurrence_cal:
                recurrence_cal = original_task.user_ids.resource_calendar_id
        elif len(original_task.user_ids) == 0 or len(original_task.user_ids.resource_calendar_id) > 1:
            recurrence_cal = self.env.user.company_id.resource_calendar_id

        if recurrence_cal and not recurrence_cal._works_on_date(original_task.planned_date_begin if has_start else original_task.date_deadline) and recurrence.repeat_unit == "day":
            new_data.update({
                field: value and value + relativedelta(weeks=1)
                for field, value in field_data.items()
            })
            field_data = {}
            date_deadline = new_data['date_deadline']
            date_begin = new_data['planned_date_begin'] if has_start else False

        elif recurrence_cal:
            if has_start:
                old_date_begin = field_data.pop('planned_date_begin')
                old_date_delta = field_data.pop('date_deadline', None) - old_date_begin
                old_dead_line_midnight = old_date_begin.replace(hour=0, minute=0, second=1)
                date_begin = datetime.combine(recurrence_cal.plan_hours(0, old_dead_line_midnight + recurrence._get_recurrence_delta(), True).date(), old_date_begin.time())
                date_deadline = (date_begin + old_date_delta)
                new_data.update({
                    'planned_date_begin': date_begin,
                    'date_deadline': date_deadline
                })
            else:
                field_data.pop('planned_date_begin', None)
                old_dead_line = field_data.pop('date_deadline')
                old_dead_line_midnight = old_dead_line.replace(hour=0, minute=0, second=1)
                date_deadline = datetime.combine(recurrence_cal.plan_hours(0, old_dead_line_midnight + recurrence._get_recurrence_delta(), True).date(), old_dead_line.time())

                new_data.update({
                    'date_deadline': date_deadline
                })
        else:
            new_data.update({
                field: value and value + recurrence._get_recurrence_delta()
                for field, value in field_data.items()
            })
            field_data = {}
            date_deadline = new_data['date_deadline']
            date_begin = new_data['planned_date_begin'] if has_start else False

        return (date_begin, date_deadline, new_data, field_data)

    def _get_original_task(self, recurrence):
        return recurrence.task_ids[0]
