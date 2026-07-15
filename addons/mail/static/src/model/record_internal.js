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
import { computed, immediateEffect, markRaw, proxy, signal, untrack } from "@odoo/owl";
import { RecordUses } from "./record_uses";
import { LocalStorageEntry } from "@mail/utils/common/local_storage";

/** Sentinel: the compute must not materialize (record deleted or compute threw). */
const SKIP_COMPUTE = Symbol("skipCompute");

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
    /**
     * Per-record memoized owl `computed()` reader for each auto-memoized model
     * getter, created lazily on first read (@see makeStore getter scan). The
     * computed wraps the raw prototype getter so a plain `get foo()` on a model
     * becomes a lazy, reactive, memoized derived value.
     *
     * @type {Map<string, () => any>}
     */
    computedGetters = new Map();
    // Note: state of fields in Maps rather than object is intentional for improved performance.
    /**
     * For computed field, determines whether the field is computing its value.
     *
     * @type {Map<string, boolean>}
     */
    fieldsComputing = new Map();
    /**
     * Fields that have a `compute` defined. Key is fieldName, Value is function of ongoing `immediateEffect` that let it stop.
     * Useful to prevent any ongoing `immediateEffect` and restart if need be.
     *
     * @type {Map<string, Function>}
     */
    fieldsComputeStop = new Map();
    /**
     * Computed field materializers: read the backing computed and write its
     * value through updateFields. Called by the field's immediate effect (push)
     * and pulled on first read, so computes reading other computed fields get
     * them materialized on demand (registration order does not matter).
     *
     * @type {Map<string, Function>}
     */
    fieldsComputeMaterialize = new Map();
    /** @type {Map<string, boolean>} */
    fieldsComputeMaterialized = new Map();
    /**
     * Fields that have a `sort` defined. Key is fieldName, Value is function of ongoing `immediateEffect` that let it stop.
     * Useful to prevent any ongoing `immediateEffect` and restart if need be.
     *
     * @type {Map<string, Function>}
     */
    fieldsSortStop = new Map();
    /**
     * For sorted fields, determines whether the field is currently sorting its
     * value (re-entrancy guard: a re-read of the list from within the sort must
     * not drive the sort again).
     *
     * @type {Map<string, boolean>}
     */
    fieldsSorting = new Map();
    /**
     * Sorted field materializers: run the backing computed's settle loop
     * (applying the reorder in place). Pulled on read by proxyGet, so a sort
     * only follows its compared fields while the field is observed.
     *
     * @type {Map<string, Function>}
     */
    fieldsSortMaterialize = new Map();
    /**
     * Names of fields that received a formal field definition (a
     * `fields.X()`), as opposed to being backed by a plain value write or a
     * read. A second formal definition for the same field is a redefinition
     * (@see proxySet): warned and ignored.
     *
     * @type {Set<string>}
     */
    fieldsDeclared = new Set();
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
            "proxyDeleteProperty",
            "proxySet",
            "compute",
            "sort",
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
        // TODO can ensureField be combined with ensurePrepared or prepareField?
        let sig = this.fieldsSignal.get(name);
        if (!sig) {
            delete record[name];
            sig = signal(initial);
            this.fieldsSignal.set(name, sig);
        }
        return sig;
    }

    /**
     * Prepare the field's per-record backing: a signal for attrs, a
     * RecordList for relations. The initial value comes from `definition`
     * when given (a declaration write intercepted by proxySet, carrying the
     * per-record default), otherwise from the record's raw own property (a
     * class-field initializer), otherwise undefined. Idempotent:
     * re-preparing an already-prepared attr only (re)applies a declaration's
     * default (a default is not an update: the signal is set directly,
     * without the update machinery).
     *
     * @param {Record} record
     * @param {string} fieldName
     * @param {any} [definition] field definition or plain initial value
     */
    prepareField(record, fieldName, definition = record[fieldName]) {
        const Model = record.Model;
        if (isRelation(Model, fieldName)) {
            if (record[fieldName] instanceof RecordList) {
                return; // already prepared
            }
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
            const defaultValue = isFieldDefinition(definition) ? definition.default : definition;
            if (this.fieldsSignal.has(fieldName)) {
                if (isFieldDefinition(definition)) {
                    const sig = this.fieldsSignal.get(fieldName);
                    if (sig() === undefined) {
                        // declaration of an already-prepared field holding no
                        // value (e.g. an observer's read created it before
                        // the declaring setup line ran): apply the declared
                        // per-record default; a field holding a value keeps
                        // it (a later default never overrides a value)
                        sig.set(defaultValue);
                    }
                    this.fieldsDefault.set(fieldName, defaultValue);
                }
            } else {
                this.ensureField(record, fieldName, defaultValue);
                this.fieldsDefault.set(fieldName, defaultValue);
            }
        }
    }

    /**
     * Register the record's localStorage-backed fields (their storage key
     * embeds the localId, so this runs in `Record.new` once the localId is
     * known) and restore the persisted values into the field signals
     * (write-back to the storage happens in updateFields). Unparsable/stale
     * entries are dropped.
     *
     * @param {Record} record
     */
    restoreLocalStorageFields(record) {
        const Model = record.Model;
        for (const lsFieldName of Model._.fieldsLocalStorage) {
            this.restoreLocalStorageField(record, lsFieldName);
        }
    }

    /**
     * Wire a single localStorage-backed field for this record (register it in
     * the key->records map and restore its persisted value). Called for every
     * localStorage field at record creation, and on demand when such a field
     * is declared dynamically on a live record (@see proxySet).
     *
     * @param {Record} record
     * @param {string} lsFieldName
     */
    restoreLocalStorageField(record, lsFieldName) {
        const { localStorageKeyToRecordFields } = record.store._;
        const localStorageKey = makeRecordFieldLocalId(record.localId, lsFieldName);
        if (!localStorageKeyToRecordFields.has(localStorageKey)) {
            localStorageKeyToRecordFields.set(localStorageKey, new Map());
        }
        localStorageKeyToRecordFields.get(localStorageKey).set(record, lsFieldName);
        const lse = new LocalStorageEntry(localStorageKey);
        this.fieldsLocalStorage.set(lsFieldName, lse);
        const value = lse.get();
        if (value === undefined) {
            lse.remove();
        } else {
            this.ensureField(record, lsFieldName).set(value);
        }
    }

    /**
     * Prepare a declared field's per-record backing (signal or RecordList) if
     * absent: a field touched before Record.new's eager loop (an observer read
     * from setup) or declared dynamically on a live record. Idempotent, and a
     * no-op for undeclared dynamic attrs (backed lazily by `ensureField`).
     *
     * @param {Record} record
     * @param {string} name
     */
    ensurePrepared(record, name) {
        const Model = record.Model;
        if (!Model._.fields.get(name)) {
            return;
        }
        if (isRelation(Model, name)) {
            if (!(record[name] instanceof RecordList)) {
                this.prepareField(record, name);
            }
        } else if (!this.fieldsSignal.has(name)) {
            this.prepareField(record, name);
        }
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
                record._.ensurePrepared(record, name);
                record[name].clear();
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
            if (Model._.fieldsGetter.has(name)) {
                // A plain `get foo()` on the model: memoize it in a per-record owl
                // computed() (created lazily) so it is a reactive, cached derived
                // value rather than re-running on every read. The computed wraps the
                // raw getter bound to the record proxy, so the field reads inside it
                // stay tracked and it recomputes only when one of them changes.
                let computedGetter = record._.computedGetters.get(name);
                if (!computedGetter) {
                    const getter = Model._.fieldsGetter.get(name);
                    computedGetter = computed(() => {
                        if (!record._.existsSignal()) {
                            return undefined;
                        }
                        return getter.call(record._proxy);
                    });
                    record._.computedGetters.set(name, computedGetter);
                }
                const value = computedGetter();
                return canBeMadeReactive(value) ? proxy(value) : value;
            }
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
        record._.ensurePrepared(record, name);
        if (Model._.fieldsCompute.get(name) && !record._.fieldsComputeStop.has(name)) {
            // lazy: the first read installs the backing computed, which
            // computes now and follows its dependencies from then on
            record._.compute(record, name);
        }
        if (Model._.fieldsSort.get(name) && !record._.fieldsSortStop.has(name)) {
            // lazy: same for the first read of a sorted field
            record._.sort(record, name);
        }
        if (
            Model._.fieldsCompute.get(name) &&
            !isRelation(Model, name) &&
            !Model._.fieldsEager.get(name) &&
            record._.fieldsComputeMaterialize.has(name)
        ) {
            // Lazy computed attr (no permanent materializer, @see compute).
            if (record._.fieldsComputing.get(name)) {
                // Self-referential read while the compute runs: return the
                // in-progress stored value, tracked, so the compute subscribes
                // to its own signal and the settle loop converges.
                const selfVal = record._.fieldsSignal.get(name)();
                return canBeMadeReactive(selfVal) ? proxy(selfVal) : selfVal;
            }
            // Drive the compute on read: the settle loop writes the value, and
            // its tracked `cmp()` reads subscribe the reader to the computed
            // (reactive while observed, quiet when not). The stored value is
            // then read untracked, so the reader tracks only the computed and
            // not the signal the settle loop wrote to (which would double-fire).
            record._.fieldsComputeMaterialize.get(name)();
            const val = untrack(() => record._.fieldsSignal.get(name)());
            return canBeMadeReactive(val) ? proxy(val) : val;
        }
        if (
            !record._.fieldsComputeMaterialized.get(name) &&
            record._.fieldsComputeMaterialize.has(name)
        ) {
            // eager compute: the permanent effect keeps it materialized; pull
            // only the very first read (before the effect's first run lands),
            // so computes reading other computed fields see them settled
            record._.fieldsComputeMaterialize.get(name)();
        }
        if (
            Model._.fieldsSort.get(name) &&
            record._.fieldsSortMaterialize.has(name) &&
            !record._.fieldsSorting.get(name)
        ) {
            // Drive the sort on read: its tracked `cmp()` reads subscribe the
            // reader, so it re-sorts while observed and stays quiet (order may
            // be stale) when unobserved. Guarded against a re-read from within
            // the running sort (which would recurse).
            record._.fieldsSortMaterialize.get(name)();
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
        if (isFieldDefinition(val)) {
            // field declaration (from setup(), or dynamically on a live
            // record): register the field on the model when unknown, then
            // prepare it and apply its per-record default. A declaration is
            // not an update: no update machinery runs.
            if (record._.fieldsDeclared.has(name)) {
                // The field already received a formal definition; a second one
                // would silently change its default/options. A plain value
                // assignment is a normal write (handled below), and a field
                // backed by a read never received a formal definition, so this
                // only fires for an actual redefinition.
                console.warn(
                    `Field "${name}" on model "${Model.getName()}" is already defined; the redefinition is ignored.`
                );
                return true;
            }
            record._.fieldsDeclared.add(name);
            if (!Model._.fields.get(name)) {
                Model._.prepareField(name, val);
                // TODO check of localStorage should probably be in prepare field too?
                if (val.localStorage) {
                    // dynamically declared on a live record: wire its local
                    // storage for this record now (records created afterwards
                    // get it wired at creation). An inverse declared this way
                    // is left to sync on the next write to the relation.
                    record._.restoreLocalStorageField(record, name); // TODO move inside prepareField and remove restoreLocalStorageFields?
                }
            }
            record._.prepareField(record, name, val);
            return true;
        }
        if (
            Model._.fields.get(name) &&
            !isRelation(Model, name) &&
            !record._.fieldsSignal.has(name)
        ) {
            // first write to a declared-but-unprepared attr (a plain
            // setup-time assignment): it is the field's per-record initial
            // value, not an update
            record._.prepareField(record, name, val);
            return true;
        }
        record._.ensurePrepared(record, name);
        return store.MAKE_UPDATE(function recordSet() {
            store._.updateFields(record, { [name]: val });
            return true;
        });
    }

    /**
     * Back the computed field with an owl computed() (the compute function,
     * bound to the record proxy) and an immediate-effect materializer that
     * writes the computed value through updateFields whenever it changes, so
     * field-specific behavior (relation normalization, inverses, insert data,
     * type coercion) keeps working.
     */
    compute(record, fieldName) {
        const Model = record.Model;
        if (!Model._.fieldsCompute.get(fieldName) || this.fieldsComputeStop.has(fieldName)) {
            return;
        }
        const store = record._rawStore;
        let runCounter = 0;
        let materializedRun = 0;
        const cmp = computed(() => {
            if (!this.existsSignal()) {
                return SKIP_COMPUTE;
            }
            if (
                !Model._.inheritsFields.has(fieldName) &&
                untrack(() => store._.updateInProgress())
            ) {
                // Park while an update cycle applies its primary writes.
                // Subscribe to the gate only while parked (for the release):
                // when running free, gate flips from nested cycles (e.g. a
                // record insert done by materializing this very value) must
                // not invalidate the computed.
                void store._.updateInProgress();
                if (!isRelation(Model, fieldName) && !Model._.fieldsEager.get(fieldName)) {
                    // Lazy attr: keep the current value while parked. The SKIP
                    // sentinel reads as a value change on this computed, and a
                    // lazy attr's reader tracks this computed (@see proxyGet),
                    // so it would re-run on every park/unpark toggle (once when
                    // the cycle starts, once when it releases) even when the
                    // settled value is unchanged. Returning the stored value
                    // (untracked) keeps the computed stable across the toggle,
                    // so observers re-run only on a real value change. Relations
                    // (no backing signal) and eager attrs (reader tracks the
                    // stored signal, not this computed) keep the sentinel.
                    return untrack(() => this.fieldsSignal.get(fieldName)());
                }
                return SKIP_COMPUTE;
            }
            runCounter++;
            this.fieldsComputing.set(fieldName, true);
            try {
                return Model._.fieldsCompute.get(fieldName).call(record._proxy);
            } catch (err) {
                store.handleError(err);
                return SKIP_COMPUTE;
            } finally {
                this.fieldsComputing.delete(fieldName);
            }
        });
        const materialize = () => {
            if (this.fieldsComputing.get(fieldName)) {
                // re-entrant read while this field's own compute is running
                // (compute cycle): callers use the current value, and the
                // in-flight run materializes the final one
                return;
            }
            // Loop until the computed settles: writing the value through
            // updateFields can re-invalidate the computed (e.g. relation
            // bookkeeping); a stale computed left behind would silently
            // swallow all future invalidations (its observers are only
            // scheduled on the fresh -> stale transition).
            for (let i = 0; i < 100; i++) {
                const computedValue = cmp();
                if (computedValue === SKIP_COMPUTE) {
                    return;
                }
                if (runCounter === materializedRun) {
                    // the computed did not re-run: settled
                    return;
                }
                materializedRun = runCounter;
                this.fieldsComputeMaterialized.set(fieldName, true);
                untrack(() => store._.updateFields(record, { [fieldName]: computedValue }));
            }
            console.warn(`compute of "${fieldName}" did not settle (compute cycle?)`);
        };
        this.fieldsComputeMaterialize.set(fieldName, materialize);
        // mark installed BEFORE the effect's first run: the compute body reads
        // fields through proxyGet, which lazily installs computes on read and
        // must see this one as already installed (re-entrancy)
        this.fieldsComputeStop.set(fieldName, () => {});
        // TODO, for next step, computed relations should be made in a way to trigger
        // the compute when either this side or the other side of the relation is accessed
        // also the inverse of a compute should be a computed too (and be read-only too)
        if (isRelation(Model, fieldName) || Model._.fieldsEager.get(fieldName)) {
            // Relations (their stored RecordList must stay coherent even when
            // held without a re-read) and declared-eager fields keep a
            // permanent materializer that follows dependencies regardless of
            // observers. Lazy attrs have no effect: proxyGet drives the compute
            // on read (@see proxyGet), so a dependency change with no observer
            // does not recompute.
            const stopFn = immediateEffect(materialize);
            this.fieldsComputeStop.set(fieldName, stopFn);
            record._registerDisposeFn(stopFn);
        }
    }
    /**
     * Back the sorted field with an owl computed(): the sort (compare
     * function reads included) runs inside the computed, so it re-runs
     * whenever the list content or any compared field changes; the reorder is
     * applied in place when it differs. Lazy: proxyGet drives it on read (@see
     * proxyGet), so a compared-field change with no observer does not re-sort
     * (the order stays stale until the next observed read). Parked during
     * update cycles like computed fields.
     */
    sort(record, fieldName) {
        const Model = record.Model;
        if (!Model._.fieldsSort.get(fieldName) || this.fieldsSortStop.has(fieldName)) {
            return;
        }
        const store = record._rawStore;
        let runCounter = 0;
        const cmp = computed(() => {
            if (!this.existsSignal()) {
                return;
            }
            if (untrack(() => store._.updateInProgress())) {
                // park while an update cycle applies its primary writes;
                // subscribe to the gate only while parked (see compute())
                void store._.updateInProgress();
                return;
            }
            runCounter++;
            // guard so a re-read of the list from within the sort (below, and
            // through the compare fn) does not drive the sort again (@see proxyGet)
            this.fieldsSorting.set(fieldName, true);
            try {
                const func = Model._.fieldsSort.get(fieldName).bind(record._proxy);
                if (isRelation(Model, fieldName)) {
                    store._.sortRecordList(record._proxy[fieldName]._proxy, func);
                    // re-read after a possible reorder: applying it replaces the
                    // raw list array, and the subscriptions must target the new
                    // one or later in-place additions go unnoticed
                    void record._proxy[fieldName]._proxy.data.forEach((i) => i);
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
                        // re-read: same re-subscription need as the relation branch
                        void record._proxy[fieldName].forEach((i) => i);
                    }
                }
            } catch (err) {
                store.handleError(err);
            } finally {
                this.fieldsSorting.delete(fieldName);
            }
        });
        let appliedRun = 0;
        const materialize = () => {
            // Loop until the computed settles: the reorder it applies
            // re-invalidates it (it read the list before writing it), and a
            // stale computed left behind would silently swallow all future
            // invalidations (see compute()).
            for (let i = 0; i < 100; i++) {
                void cmp();
                if (runCounter === appliedRun) {
                    return;
                }
                appliedRun = runCounter;
            }
            console.warn(`sort of "${fieldName}" did not settle`);
        };
        this.fieldsSortMaterialize.set(fieldName, materialize);
        // mark installed; lazy: no permanent effect, proxyGet drives on read
        this.fieldsSortStop.set(fieldName, () => {});
    }
}
