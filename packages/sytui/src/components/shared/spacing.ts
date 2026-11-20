/**
 * The one spacing scale of fields and forms. Every field, form and popup default reads its gaps
 * from here, so a change lands in one place. A nonzero gap is a whole row on the cell route (the
 * smallest gap that keeps a field's focus ring off its neighbours) and its pixel value on the
 * pixel route, so the same token is tight on one and a full row on the other.
 *
 * | token | between | pixels |
 * |---|---|---|
 * | {@link FIELD_STACK} | label, control, description and error of one field | 0 |
 * | {@link FORM_STACK} | one field and the next, a field and its submit button | 16 |
 * | {@link POPUP_OFFSET} | a trigger or field and the popover under it (the `Popover` default) | one row |
 */

/** The column of one field: its label, its control, then the description and the error, with no gap rows between them (a control is already three rows tall). */
export const FIELD_STACK = "flex flex-col";

/** The column of a form (and of an autocomplete: its input, then its list): wider than a field's own gaps so fields read as separate. */
export const FORM_STACK = "flex flex-col gap-[16px]";

/** Rows between a trigger or field and the popup that hangs under it, so the popup never sits on the field's ring. */
export const POPUP_OFFSET = 1;
