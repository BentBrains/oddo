/** @typedef {import("./record").Record} Record */
/** @typedef {import("./record_list").RecordList} RecordList */

import {
    IS_RECORD_SYM,
    isFieldDefinition,
    isMany,
    isRelation,
    makeRecordFieldLocalId,
    technicalKeysOnRecords,
    untrackFunctions,
} from "./misc";
import { RecordList } from "./record_list";
import { immediateEffect, markRaw, proxy, signal, untrack } from "@odoo/owl";
import { RecordUses } from "./record_uses";
import { LocalStorageEntry } from "@mail/utils/common/local_storage";

/**
 * Mirror of owl's internal `canBeMadeReactive` (not exported): only plain
 * objects, arrays, Set, Map and WeakMap can be wrapped in a reactive proxy.
 * Used to deep-proxify object/array attr values on read so in-place
 * mutations stay reactive.
 */
function canBeMadeReactive(value) {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    if (
        Array.isArray(value) ||
        value instanceof Set ||
        value instanceof Map ||
        value instanceof WeakMap
    ) {
        return true;
    }
    return Object.prototype.toString.call(value) === "[object Object]";
}

export class RecordInternal {
    [IS_RECORD_SYM] = true;
    /**
     * All dispose functions for this record.
     * For the store, this stores the dispose functions of all records.
     * Useful to automatically call the dispose functions when the record is deleted or in-between each tests.
     *
     * @type {Set<Function>}
     */
    disposeFns = new Set();
    // Note: state of fields in Maps rather than object is intentional for improved performance.
    /**
     * For computed field, determines whether the field is computing its value.
     *
     * @type {Map<string, boolean>}
     */
    fieldsComputing = new Map();
    /**
     * On lazy-sorted field, determines whether the field should be (re-)sorted
     * when it's needed (i.e. accessed). Eager sorted fields are immediately re-sorted at end of update cycle,
     * whereas lazy sorted fields wait extra for them being needed.
     *
     * @type {Map<string, boolean>}
     */
    fieldsSortOnNeed = new Map();
    /**
     * On lazy sorted-fields, determines whether this field is needed (i.e. accessed).
     *
     * @type {Map<string, boolean>}
     */
    fieldsSortInNeed = new Map();
    /**
     * For sorted field, determines whether the field is sorting its value.
     *
     * @type {Map<string, boolean>}
     */
    fieldsSorting = new Map();
    /**
     * On lazy computed-fields, determines whether this field is needed (i.e. accessed).
     *
     * @type {Map<string, boolean>}
     */
    fieldsComputeInNeed = new Map();
    /**
     * on lazy-computed field, determines whether the field should be (re-)computed
     * when it's needed (i.e. accessed). Eager computed fields are immediately re-computed at end of update cycle,
     * whereas lazy computed fields wait extra for them being needed.
     *
     * @type {Map<string, boolean>}
     */
    fieldsComputeOnNeed = new Map();
    /**
     * Fields that have an `compute` defined. Key is fieldName, Value is function of ongoing `immediateEffect` that let it stop.
     * Useful to prevent any ongoing `immediateEffect` and restart if need be.
     *
     * @type {Map<string, Function>}
     */
    fieldsComputeStop = new Map();
    /**
     * Fields that have an `onUpdate` defined. Key is fieldName, Value is function of ongoing `onChange` that can be disposed.
     * Useful to prevent any ongoing onChange and restart if need be.
     *
     * @type {Map<string, Function>}
     */
    fieldsOnUpdateStop = new Map();
    /**
     * Fields that have an `sort` defined. Key is fieldName, Value is function of ongoing `immediateEffect` that let it stop.
     * Useful to prevent any ongoing `immediateEffect` and restart if need be.
     *
     * @type {Map<string, Function>}
     */
    fieldsSortStop = new Map();
    /** @type {Map<string, any>} */
    fieldsDefault = new Map();
    uses = new RecordUses();
    /**
     * Per attr-field signal: the field's value lives here (sole storage). Internal
     * code and the proxy get/set traps read/write it directly, so reactivity is per
     * field.
     *
     * @type {Map<string, import("@odoo/owl").Signal>}
     */
    fieldsSignal = new Map();
    /**
     * Reactive "record exists" flag, read by `exists()` (true until the record is
     * hard-deleted).
     *
     * @type {import("@odoo/owl").Signal<boolean>}
     */
    existsSignal = signal(true);
    /** @type {string} */
    localId;
    /** @type {Map<string, import("@mail/model/field_version").SingleFieldVersion|import("@mail/model/field_version").ManyFieldVersion>} */
    fieldsVersion = new Map();

    /**
     * For fields that use local storage, this map contains the "ls" object that eases interactions on the related
     * local storage entry. For instance, instead of having to write `browser.localStorage.setItem(EXACT_LOCAL_STORAGE_ENTRY_OF_FIELD, value)`,
     * this "ls" object allow to just write the equivalent expression with `ls.set(value)`
     *
     * @type {Map<string, LocalStorageEntry>}
     */
    fieldsLocalStorage = new Map();

    constructor() {
        markRaw(this);
        untrackFunctions(this, [
            "ensureField",
            "prepareField",
            "prepareFieldOnUpdate",
            "proxyDeleteProperty",
            "proxySet",
            "requestCompute",
            "requestSort",
            "compute",
            "sort",
            "onUpdate",
        ]);
    }

    /**
     * Ensure the attr field `name` is backed by a signal, the sole storage for its
     * value. Created eagerly for declared attr fields and lazily for dynamic
     * (undeclared) attributes. Internal code and the proxy get/set traps read/write
     * this signal directly; drop any same-named raw property (e.g. a class-field
     * initializer) so a raw `record[name]` cannot shadow it. Returns the signal.
     *
     * @param {Record} record
     * @param {string} name
     * @param {any} [initial]
     * @returns {import("@odoo/owl").Signal}
     */
    ensureField(record, name, initial) {
        let sig = this.fieldsSignal.get(name);
        if (!sig) {
            delete record[name];
            sig = signal(initial);
            this.fieldsSignal.set(name, sig);
        }
        return sig;
    }

    /**
     * @param {Record} record
     * @param {string} fieldName
     */
    prepareField(record, fieldName) {
        const Model = record.Model;
        if (isRelation(Model, fieldName)) {
            // Relational fields contain symbols for detection in original class.
            // This constructor is called on genuine records:
            // - 'one' fields => undefined
            // - 'many' fields => RecordList
            // record[name]?.[0] is ONE_SYM or MANY_SYM
            const recordList = new RecordList();
            Object.assign(recordList._, {
                name: fieldName,
                owner: record,
            });
            Object.assign(recordList, {
                _raw: recordList,
                _store: record.store,
            });
            record[fieldName] = recordList;
            this.fieldsDefault.set(fieldName, recordList);
        } else {
            const defaultValue = isFieldDefinition(record[fieldName])
                ? record[fieldName].default
                : record[fieldName];
            this.ensureField(record, fieldName, defaultValue);
            this.fieldsDefault.set(fieldName, defaultValue);
        }
        // register local storage fields
        for (const lsFieldName of Model._.fieldsLocalStorage) {
            const { localStorageKeyToRecordFields } = record.store._;
            const localStorageKey = makeRecordFieldLocalId(record.localId, lsFieldName);
            if (!localStorageKeyToRecordFields.has(localStorageKey)) {
                localStorageKeyToRecordFields.set(localStorageKey, new Map());
            }
            localStorageKeyToRecordFields.get(localStorageKey).set(record, lsFieldName);
            this.fieldsLocalStorage.set(lsFieldName, new LocalStorageEntry(localStorageKey));
        }
        if (Model._.fieldsCompute.get(fieldName)) {
            if (!Model._.fieldsEager.get(fieldName)) {
                record.registerOnChange(record._proxy, fieldName, () => {
                    if (this.fieldsComputing.get(fieldName)) {
                        /**
                         * Use a reactive to reset the computeInNeed flag when there is
                         * a change. This assumes when other reactive are still
                         * observing the value, its own callback will reset the flag to
                         * true through the proxy getters.
                         */
                        this.fieldsComputeInNeed.delete(fieldName);
                    }
                });
                // reset flags triggered by registering onChange
                this.fieldsComputeInNeed.delete(fieldName);
                this.fieldsSortInNeed.delete(fieldName);
            }
        }
        if (Model._.fieldsSort.get(fieldName)) {
            if (!Model._.fieldsEager.get(fieldName)) {
                record.registerOnChange(record._proxy, fieldName, () => {
                    if (this.fieldsSorting.get(fieldName)) {
                        /**
                         * Use a reactive to reset the inNeed flag when there is a
                         * change. This assumes if another reactive is still observing
                         * the value, its own callback will reset the flag to true
                         * through the proxy getters.
                         */
                        this.fieldsSortInNeed.delete(fieldName);
                    }
                });
                // reset flags triggered by registering onChange
                this.fieldsComputeInNeed.delete(fieldName);
                this.fieldsSortInNeed.delete(fieldName);
            }
        }
        if (Model._.fieldsOnUpdate.get(fieldName)) {
            this.prepareFieldOnUpdate(record, fieldName);
        }
    }

    /**
     * @param {Record} record
     * @param {string} fieldName
     */
    prepareFieldOnUpdate(record, fieldName) {
        const Model = record.Model;
        const store = Model.store;
        const fn = store._onChange(record._proxy, fieldName, () => {
            if (store._.UPDATE !== 0) {
                untrack(() => store._.ADD_QUEUE("onUpdate", record, fieldName));
            } else {
                this.onUpdate(record, fieldName);
            }
        });
        this.fieldsOnUpdateStop.set(fieldName, fn);
    }

    /**
     * @param {Record} record
     * @param {string} name
     */
    proxyDeleteProperty(record, name) {
        const Model = record.Model;
        if (Model._.parentFields.has(name)) {
            const parentFieldName = Model._.parentFields.get(name);
            const parentRecordProxy = record._proxy[parentFieldName];
            return Reflect.deleteProperty(parentRecordProxy, name);
        }
        return Model._rawStore.MAKE_UPDATE(function recordDeleteProperty() {
            if (isRelation(Model, name)) {
                const recordList = record[name];
                recordList.clear();
                return true;
            }
            // Attr value lives in its signal: clear it there.
            record._.ensureField(record, name).set(undefined);
            return true;
        });
    }

    /**
     * @param {Record} record
     * @param {string} name
     */
    proxyGet(record, name) {
        const Model = record.Model;
        const Models = record._rawStore.Models;
        if (Model._.parentFields.has(name)) {
            const parentFieldName = Model._.parentFields.get(name);
            const parentRecordProxy = record._proxy[parentFieldName];
            if (!parentRecordProxy) {
                const ParentModel = Models[Model._.fieldsTargetModel.get(parentFieldName)];
                if (isMany(ParentModel, name)) {
                    return [];
                }
                return;
            }
            return Reflect.get(parentRecordProxy, name);
        }
        if (!Model._.fields.get(name)) {
            let res = Reflect.get(...arguments);
            if (typeof res === "function") {
                res = res.bind(record._proxy);
            } else if (
                res === undefined &&
                typeof name === "string" &&
                !technicalKeysOnRecords.includes(name) &&
                !(name in Object.getPrototypeOf(record))
            ) {
                // Dynamic (undeclared) data attr (e.g. `store.abc`) read before any
                // write: back it by a signal so it stays reactive.
                const value = record._.ensureField(record, name)();
                return canBeMadeReactive(value) ? proxy(value) : value;
            } else if (typeof name === "symbol" && record._.fieldsSignal.has(name)) {
                // A symbol-keyed field (e.g. written through insert data) is stored
                // in a signal, not on the record: read it from there.
                const value = record._.fieldsSignal.get(name)();
                return canBeMadeReactive(value) ? proxy(value) : value;
            }
            return res;
        }
        if (Model._.fieldsCompute.get(name) && !Model._.fieldsEager.get(name)) {
            if (!record._.fieldsComputing.get(name)) {
                // Only a read from OUTSIDE the field's own recompute marks it
                // "in need" (actively observed => recompute eagerly). While the
                // field computes, its fresh write fires observers synchronously
                // (fieldsComputing is still set here, deleted only after the
                // write); a re-read from those (the onChange reset in
                // prepareField, or an immediate-effect observer) must not re-arm
                // the flag faster than that reset clears it, else the field
                // stays flagged observed-forever and recomputes eagerly even
                // once nothing watches it.
                // A compute reading its OWN field also lands here: the reactive
                // subscription still happens below, but owl never re-runs an
                // effect for its own write (a computation is STALE throughout
                // its run and onWriteAtom only re-schedules idle observers), so
                // a self-referential compute settles in one pass per external
                // dependency change. It cannot iterate to a fixpoint: it must
                // yield its final value in a single pass.
                record._.fieldsComputeInNeed.set(name, true);
            }
            if (record._.fieldsComputeOnNeed.get(name)) {
                record._.compute(record, name, { fromInNeed: true });
            }
        }
        if (Model._.fieldsSort.get(name) && !Model._.fieldsEager.get(name)) {
            record._.fieldsSortInNeed.set(name, true);
            if (record._.fieldsSortOnNeed.get(name)) {
                record._.sort(record, name, { fromInNeed: true });
            }
        }
        if (isRelation(Model, name)) {
            const recordListProxy = record[name]._proxy;
            if (isMany(Model, name)) {
                return recordListProxy;
            }
            return recordListProxy[0];
        }
        // Attr field: read the value straight from its signal (the sole
        // storage), which subscribes the active computation. Deep-proxify
        // object/array values so in-place mutations stay reactive.
        const val = record._.fieldsSignal.get(name)();
        return canBeMadeReactive(val) ? proxy(val) : val;
    }

    /**
     * @param {Record} record
     * @param {string} name
     * @param {any} val
     */
    proxySet(record, name, val) {
        const Model = record.Model;
        const store = record._rawStore;
        if (Model._.parentFields.has(name)) {
            const parentFieldName = Model._.parentFields.get(name);
            const parentRecordProxy = record._proxy[parentFieldName];
            return Reflect.set(parentRecordProxy, name, val);
        }
        return store.MAKE_UPDATE(function recordSet() {
            store._.updateFields(record, { [name]: val });
            return true;
        });
    }

    requestCompute(record, fieldName, { force = false } = {}) {
        if (!record._.existsSignal()) {
            return;
        }
        const Model = record.Model;
        if (!Model._.fieldsCompute.get(fieldName)) {
            return;
        }
        const store = record._rawStore;
        if (store._.UPDATE !== 0 && !force) {
            store._.ADD_QUEUE("compute", record, fieldName);
        } else {
            if (Model._.fieldsEager.get(fieldName) || this.fieldsComputeInNeed.get(fieldName)) {
                this.compute(record, fieldName);
            } else {
                this.fieldsComputeOnNeed.set(fieldName, true);
            }
        }
    }
    requestSort(record, fieldName, { force } = {}) {
        if (!record._.existsSignal()) {
            return;
        }
        const Model = record.Model;
        if (!Model._.fieldsSort.get(fieldName)) {
            return;
        }
        const store = record._rawStore;
        if (store._.UPDATE !== 0 && !force) {
            store._.ADD_QUEUE("sort", record, fieldName);
        } else {
            if (Model._.fieldsEager.get(fieldName) || this.fieldsSortInNeed.get(fieldName)) {
                this.sort(record, fieldName);
            } else {
                this.fieldsSortOnNeed.set(fieldName, true);
            }
        }
    }
    /**
     * @param {Record} record
     * @param {string} fieldName
     * @param {Object} [param2={}]
     * @param {boolean} [param2.fromInNeed] whether the compute is triggered from an "in-need" observer.
     *  Useful to force keeping the "in-need" flag, as the "in-need" is automatically reset whenever a computing value has changed.
     *  The "in-need" flag is expected to be set again by observed on the next read, but if the compute is immediately triggered
     *  by the "in-need" then that's the case the `fromInNeed: true` and it should preserve for this ongoing compute.
     */
    compute(record, fieldName, { fromInNeed } = {}) {
        const Model = record.Model;
        if (!Model._.fieldsCompute.get(fieldName)) {
            return;
        }
        const prevStopFn = this.fieldsComputeStop.get(fieldName);
        if (prevStopFn) {
            record._runDisposeFn(prevStopFn);
        }
        let triggered = false;
        const stopFn = immediateEffect(() => {
            if (triggered) {
                this.requestCompute(record, fieldName);
                return;
            }
            const store = record._rawStore;
            this.fieldsComputing.set(fieldName, true);
            this.fieldsComputeOnNeed.delete(fieldName);
            let computedValue;
            try {
                computedValue = Model._.fieldsCompute.get(fieldName).call(record._proxy);
            } catch (err) {
                store.handleError(err);
            }
            store._.updateFields(record, { [fieldName]: computedValue });
            this.fieldsComputing.delete(fieldName);
        });
        this.fieldsComputeStop.set(fieldName, stopFn);
        record._registerDisposeFn(stopFn);
        if (fromInNeed) {
            this.fieldsComputeInNeed.set(fieldName, true);
        }
        triggered = true;
    }
    /**
     * @param {Record} record
     * @param {string} fieldName
     * @param {Object} [param2={}]
     * @param {boolean} [param2.fromInNeed] whether the sort is triggered from an "in-need" observer.
     *  Useful to force keeping the "in-need" flag, as the "in-need" is automatically reset whenever a sorting value has changed.
     *  The "in-need" flag is expected to be set again by observed on the next read, but if the sort is immediately triggered
     *  by the "in-need" then that's the case the `fromInNeed: true` and it should preserve for this ongoing sort.
     */
    sort(record, fieldName, { fromInNeed } = {}) {
        const Model = record.Model;
        if (!Model._.fieldsSort.get(fieldName)) {
            return;
        }
        const prevStopFn = this.fieldsSortStop.get(fieldName);
        if (prevStopFn) {
            record._runDisposeFn(prevStopFn);
        }
        let triggered = false;
        const stopFn = immediateEffect(() => {
            if (triggered) {
                this.requestSort(record, fieldName);
                return;
            }
            const store = record._rawStore;
            this.fieldsSortOnNeed.delete(fieldName);
            this.fieldsSorting.set(fieldName, true);
            const func = Model._.fieldsSort.get(fieldName).bind(record._proxy);
            if (isRelation(Model, fieldName)) {
                try {
                    store._.sortRecordList(record._proxy[fieldName]._proxy, func);
                } catch (err) {
                    store.handleError(err);
                }
            } else {
                // Sort a copy of the reactive list: the compare fn reads each item's
                // fields through the reactive elements, so the sort re-runs when a
                // sorted-on field changes. Reactive observers aren't triggered while
                // sorting since it operates on a copy.
                const current = record._proxy[fieldName];
                const copy = [...current];
                copy.sort(func);
                const hasChanged = copy.some((item, index) => item !== current[index]);
                if (hasChanged) {
                    record._proxy[fieldName] = copy;
                }
            }
            this.fieldsSorting.delete(fieldName);
        });
        this.fieldsSortStop.set(fieldName, stopFn);
        record._registerDisposeFn(stopFn);
        if (fromInNeed) {
            this.fieldsSortInNeed.set(fieldName, true);
        }
        triggered = true;
    }
    onUpdate(record, fieldName) {
        const store = record._rawStore;
        const Model = record.Model;
        if (!Model._.fieldsOnUpdate.get(fieldName)) {
            return;
        }
        this.fieldsOnUpdateStop.get(fieldName)?.();
        try {
            Model._.fieldsOnUpdate
                .get(fieldName)
                .forEach((fn) => fn.call(record._proxy, record._proxy[fieldName]));
        } catch (err) {
            store.handleError(err);
        }
        this.prepareFieldOnUpdate(record, fieldName);
    }
}
