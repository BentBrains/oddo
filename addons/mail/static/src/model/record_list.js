import { isRecord, untrackFunctions } from "./misc";

import { markRaw, proxy, signal } from "@odoo/owl";

/** @typedef {import("./record").Record} Record */

/** @param {RecordList} reclist */
function getInverse(reclist) {
    return reclist._.owner.Model._.fieldsInverse.get(reclist._.name);
}

/** @param {RecordList} reclist */
function getTargetModel(reclist) {
    return reclist._.owner.Model._.fieldsTargetModel.get(reclist._.name);
}

/** @param {RecordList} reclist */
function isComputeField(reclist) {
    return reclist._.owner.Model._.fieldsCompute.get(reclist._.name);
}

/** @param {RecordList} reclist */
function isSortField(reclist) {
    return reclist._.owner.Model._.fieldsSort.get(reclist._.name);
}

/** @param {RecordList} reclist */
function isEager(reclist) {
    return reclist._.owner.Model._.fieldsEager.get(reclist._.name);
}

/** @param {RecordList} reclist */
function setComputeInNeed(reclist) {
    reclist._.owner._.fieldsComputeInNeed.set(reclist._.name, true);
}

/** @param {RecordList} reclist */
function setSortInNeed(reclist) {
    reclist._.owner._.fieldsSortInNeed.set(reclist._.name, true);
}

/** @param {RecordList} reclist */
function isComputeOnNeed(reclist) {
    return reclist._.owner._.fieldsComputeOnNeed.get(reclist._.name);
}

/** @param {RecordList} reclist */
function isSortOnNeed(reclist) {
    return reclist._.owner._.fieldsSortOnNeed.get(reclist._.name);
}

/** @param {RecordList} reclist */
function computeField(reclist) {
    reclist._.owner._.compute(reclist._.owner, reclist._.name, { fromInNeed: true });
}

/** @param {RecordList} reclist */
function sortField(reclist) {
    reclist._.owner._.sort(reclist._.owner, reclist._.name, { fromInNeed: true });
}

/** @param {RecordList} reclist */
function isOne(reclist) {
    return reclist._.owner.Model._.fieldsOne.get(reclist._.name);
}

export class RecordListInternal {
    /** @type {string} */
    name;
    /** @type {Record} */
    owner;
    /**
     * The localId list, this relation's sole storage. Exposed through the RecordList's
     * `data` accessor (see there for the per-key vs. whole-list reactivity split); read
     * raw via `dataSignal()` only for non-reactive bookkeeping.
     *
     * @type {import("@odoo/owl").Signal<string[]>}
     */
    dataSignal = signal([]);

    constructor() {
        markRaw(this);
        untrackFunctions(this, ["assign", "proxySet"]);
    }

    /**
     * Version of add() that does not update the inverse.
     * This is internally called when inserting (with intent to add)
     * on relational field with inverse, to prevent infinite loops.
     *
     * @param {RecordList} recordList
     * @param {...Record}
     */
    addNoinv(recordList, ...records) {
        const self = this;
        const store = recordList._store;
        if (isOne(recordList)) {
            const last = records.at(-1);
            if (isRecord(last) && last.in(recordList)) {
                return;
            }
            const record = self.insert(
                recordList,
                last,
                function recordList_AddNoInvOneInsert(record) {
                    if (record.localId !== recordList.data[0]) {
                        const old = recordList._proxy.at(-1);
                        recordList._proxy.data.pop();
                        old?._.uses.delete(recordList);
                        recordList._proxy.data.push(record.localId);
                        self.syncLength(recordList);
                        record._.uses.add(recordList);
                    }
                },
                { inv: false }
            );
            store._.ADD_QUEUE("onAdd", self.owner, self.name, record);
            return;
        }
        for (const val of records) {
            if (isRecord(val) && val.in(recordList)) {
                continue;
            }
            const record = self.insert(
                recordList,
                val,
                function recordList_AddNoInvManyInsert(record) {
                    if (recordList.data.indexOf(record.localId) === -1) {
                        recordList._proxy.data.push(record.localId);
                        self.syncLength(recordList);
                        record._.uses.add(recordList);
                    }
                },
                { inv: false }
            );
            store._.ADD_QUEUE("onAdd", self.owner, self.name, record);
        }
    }
    /** @param {R[]|any[]} data */
    assign(recordList, data) {
        const self = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListAssign() {
            /** @type {Record[]|Set<Record>|RecordList<Record|any[]>} */
            const collection = isRecord(data) ? [data] : data;
            // data and collection could be same record list,
            // save before clear to not push mutated recordlist that is empty
            const vals = [...collection];
            const oldRecords = recordList._proxy.slice().map((recordProxy) => recordProxy._raw);
            const newRecords = vals.map((val) =>
                self.insert(recordList, val, function recordListAssignInsert(record) {
                    if (record.notIn(oldRecords)) {
                        record._.uses.add(recordList);
                        store._.ADD_QUEUE("onAdd", self.owner, self.name, record);
                    }
                })
            );
            const inverse = getInverse(recordList);
            for (const oldRecord of oldRecords) {
                if (oldRecord.notIn(newRecords)) {
                    oldRecord._.uses.delete(recordList);
                    store._.ADD_QUEUE("onDelete", self.owner, self.name, oldRecord);
                    if (inverse) {
                        store._.updateFields(oldRecord, {
                            [inverse]: [["DELETE", self.owner]],
                        });
                    }
                }
            }
            recordList._proxy.data = newRecords.map((newRecord) => newRecord.localId);
            recordList._.syncLength(recordList);
        });
    }
    /**
     * Version of delete() that does not update the inverse.
     * This is internally called when inserting (with intent to delete)
     * on relational field with inverse, to prevent infinite loops.
     *
     * @param {RecordList} recordList
     * @param {...Record}
     */
    deleteNoinv(recordList, ...records) {
        const self = this;
        const store = recordList._store;
        for (const val of records) {
            const record = this.insert(
                recordList,
                val,
                function recordList_DeleteNoInv_Insert(record) {
                    const index = recordList.data.indexOf(record.localId);
                    if (index !== -1) {
                        recordList.splice.call(recordList._proxy, index, 1);
                        self.syncLength(recordList);
                    }
                },
                { inv: false }
            );
            store._.ADD_QUEUE("onDelete", self.owner, self.name, record);
        }
    }
    /**
     * @param {RecordList} recordList
     * @param {R|any} val
     * @param {(R) => void} [fn] function that is called in-between preinsert and
     *   insert. Preinsert only inserted what's needed to make record, while
     *   insert finalize with all remaining data.
     * @param {boolean} [inv=true] whether the inverse should be added or not.
     *   It is always added except when during an insert on a relational field,
     *   in order to avoid infinite loop.
     * @param {"ADD"|"DELETE} [mode="ADD"] the mode of insert on the relation.
     *   Important to match the inverse. Most of the time it's "ADD", that is when
     *   inserting the relation the inverse should be added. Exception when the insert
     *   comes from deletion, we want to "DELETE".
     */
    insert(recordList, val, fn, { inv = true, mode = "ADD" } = {}) {
        const inverse = getInverse(recordList);
        const targetModel = getTargetModel(recordList);
        if (typeof val !== "object") {
            if (Array.isArray(recordList._store[targetModel].id)) {
                throw new Error(
                    `Cannot insert "${val}" on relational field "${recordList._.owner.Model.getName()}/${
                        recordList._.name
                    }": target model "${targetModel}" doesn't support single-id data!`
                );
            }
            // single-id data
            val = { [recordList._store[targetModel].id]: val };
        }
        if (inverse && inv) {
            // special command to call addNoinv/deleteNoInv, to prevent infinite loop
            const target = isRecord(val) && val._raw === val ? val._proxy : val;
            target[inverse] = [[mode === "ADD" ? "ADD.noinv" : "DELETE.noinv", recordList._.owner]];
        }
        /** @type {R} */
        let newRecordProxy;
        if (!isRecord(val)) {
            newRecordProxy = recordList._store[targetModel].preinsert(val);
        } else {
            newRecordProxy = val;
        }
        const newRecord = newRecordProxy._raw;
        fn?.(newRecord);
        if (!isRecord(val)) {
            // was preinserted, fully insert now
            recordList._store[targetModel].insert(val);
        }
        return newRecord;
    }
    proxyGet(recordList, name, recordListProxy) {
        if (
            typeof name === "symbol" ||
            Object.keys(recordList).includes(name) ||
            Object.prototype.hasOwnProperty.call(recordList.constructor.prototype, name)
        ) {
            let res = Reflect.get(...arguments);
            if (typeof res === "function") {
                res = res.bind(recordListProxy);
            }
            return res;
        }
        if (isComputeField(recordList) && !isEager(recordList)) {
            setComputeInNeed(recordList);
            if (isComputeOnNeed(recordList)) {
                computeField(recordList);
            }
        }
        if (name === "length") {
            return recordListProxy.data.length;
        }
        if (isSortField(recordList) && !isEager(recordList)) {
            setSortInNeed(recordList);
            if (isSortOnNeed(recordList)) {
                sortField(recordList);
            }
        }
        if (typeof name !== "symbol" && !window.isNaN(parseInt(name))) {
            // support for "array[index]" syntax
            const index = parseInt(name);
            return recordListProxy._store.recordByLocalId.get(recordListProxy.data[index]);
        }
        // Attempt an unimplemented array method call
        const array = [...recordList[Symbol.iterator].call(recordListProxy)];
        return array[name]?.bind(array);
    }
    proxySet(recordList, name, val, recordListProxy) {
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListSet() {
            if (typeof name !== "symbol" && !window.isNaN(parseInt(name))) {
                // support for "array[index] = r3" syntax
                const index = parseInt(name);
                recordList._.insert(recordList, val, function recordListSet_Insert(newRecord) {
                    const oldRecord = recordList._store.recordByLocalId.get(
                        recordList.data[index]
                    )._raw;
                    recordListProxy.data[index] = newRecord?.localId;
                    if (oldRecord && oldRecord.notEq(newRecord)) {
                        oldRecord._.uses.delete(recordList);
                    }
                    store._.ADD_QUEUE("onDelete", recordList._.owner, recordList._.name, oldRecord);
                    const inverse = getInverse(recordList);
                    if (inverse) {
                        store._.updateFields(oldRecord, {
                            [inverse]: [["DELETE", recordList._.owner]],
                        });
                    }
                    if (newRecord) {
                        newRecord._.uses.add(recordList);
                        store._.ADD_QUEUE(
                            "onAdd",
                            recordList._.owner,
                            recordList._.name,
                            newRecord
                        );
                        if (inverse) {
                            store._.updateFields(newRecord, {
                                [inverse]: [["ADD", recordList._.owner]],
                            });
                        }
                    }
                });
            } else if (name === "length") {
                const newLength = parseInt(val);
                if (newLength !== recordList.data.length) {
                    if (newLength < recordList.data.length) {
                        recordList.splice.call(
                            recordListProxy,
                            newLength,
                            recordList.length - newLength
                        );
                    }
                    recordListProxy.data.length = newLength;
                    recordList._.syncLength(recordList);
                }
            } else {
                return Reflect.set(recordList, name, val, recordListProxy);
            }
            return true;
        });
    }
    /**
     * Sync reclist.data length with array length, as to not introduce confusion while debugging
     *
     * @param {RecordList} reclist
     */
    syncLength(reclist) {
        reclist.length = reclist.data.length;
    }
}

/** * @template {Record} R */
export class RecordList extends Array {
    /** @type {import("models").Store} */
    _store;
    /** @type {this} */
    _raw;
    /** @type {this} */
    _proxy;
    _ = new RecordListInternal();
    /**
     * The localId list, as two deliberate reactive channels so each list operation
     * notifies observers exactly once:
     *  - reads and in-place mutations go through `proxy(dataSignal())`, owl's fine-grained
     *    per-key reactivity, so a `push`/`splice` notifies only the positions that changed;
     *  - whole-list replacement (`this.data = [...]`) goes through `dataSignal.set()`, the
     *    signal's single atom, so a reorder notifies once, not once per moved index.
     * Neither channel alone works: `signal.Array` is a single atom (an in-place push fires
     * it twice and over-notifies), while a coarse `signal` with `.set` for everything loses
     * the reorder's notify to immediateEffect re-entrancy (under-notifies). Both break the
     * "record list sort should be manually observable" test.
     *
     * @type {string[]}
     */
    get data() {
        return proxy(this._.dataSignal());
    }
    set data(localIds) {
        this._.dataSignal.set(localIds);
    }

    constructor() {
        super();
        untrackFunctions(this, [
            "add",
            "clear",
            "delete",
            "pop",
            "push",
            "shift",
            "splice",
            "unshift",
        ]);
        const recordList = markRaw(this); // record list is reactive through data/dataSignal
        recordList._raw = recordList;
        recordList._proxy = new Proxy(recordList, {
            get: (...args) => recordList._.proxyGet(...args),
            set: (...args) => recordList._.proxySet(...args),
        });
        markRaw(recordList._proxy); // record list is reactive through data/dataSignal
        return recordList;
    }
    /** @param {R[]} records */
    push(...records) {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListPush() {
            for (const val of records) {
                const record = recordList._.insert(
                    recordList,
                    val,
                    function recordListPushInsert(record) {
                        recordList._proxy.data.push(record.localId);
                        recordList._.syncLength(recordList);
                        record._.uses.add(recordList);
                    }
                );
                store._.ADD_QUEUE("onAdd", recordList._.owner, recordList._.name, record);
                const inverse = getInverse(recordList);
                if (inverse) {
                    store._.updateFields(record, { [inverse]: [["ADD", recordList._.owner]] });
                }
            }
            return recordListProxy.data.length;
        });
    }
    /** @returns {R} */
    pop() {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListPop() {
            /** @type {R} */
            const oldRecordProxy = recordListProxy.at(-1);
            if (oldRecordProxy) {
                recordList.splice.call(recordListProxy, recordListProxy.length - 1, 1);
            }
            return oldRecordProxy;
        });
    }
    /** @returns {R} */
    shift() {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListShift() {
            const recordProxy = recordListProxy._store.recordByLocalId.get(
                recordListProxy.data.shift()
            );
            recordList._.syncLength(recordList);
            if (!recordProxy) {
                return;
            }
            const record = recordProxy._raw;
            record._.uses.delete(recordList);
            store._.ADD_QUEUE("onDelete", recordList._.owner, recordList._.name, record);
            const inverse = getInverse(recordList);
            if (inverse) {
                store._.updateFields(record, { [inverse]: [["DELETE", recordList._.owner]] });
            }
            return recordProxy;
        });
    }
    /** @param {R[]} records */
    unshift(...records) {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListUnshift() {
            for (let i = records.length - 1; i >= 0; i--) {
                const record = recordList._.insert(recordList, records[i], (record) => {
                    recordList._proxy.data.unshift(record.localId);
                    recordList._.syncLength(recordList);
                    record._.uses.add(recordList);
                });
                store._.ADD_QUEUE("onAdd", recordList._.owner, recordList._.name, record);
                const inverse = getInverse(recordList);
                if (inverse) {
                    store._.updateFields(record, { [inverse]: [["ADD", recordList._.owner]] });
                }
            }
            return recordListProxy.data.length;
        });
    }
    /** @param {R} recordProxy */
    indexOf(recordProxy) {
        const recordListProxy = this;
        return recordListProxy.data.indexOf(recordProxy?._raw.localId);
    }
    /**
     * @param {number} [start]
     * @param {number} [deleteCount]
     * @param {...R} [newRecordsProxy]
     */
    splice(start, deleteCount, ...newRecordsProxy) {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListSplice() {
            const oldRecordLocalIds = recordList.data.slice(start, start + deleteCount);
            const oldRecords = oldRecordLocalIds.map(
                (localId) => recordList._store.recordByLocalId.get(localId)._raw
            );
            const list = recordListProxy.data.slice(); // splice on copy of list so that reactive observers not triggered while splicing
            list.splice(
                start,
                deleteCount,
                ...newRecordsProxy.map((newRecordProxy) => newRecordProxy._raw.localId)
            );
            if (isOne(recordList) && start === 0 && deleteCount === 1) {
                // avoid replacing whole list, to avoid triggering observers too much
                if (list.length === 0) {
                    recordList._proxy.data.pop();
                } else {
                    recordList._proxy.data[0] = list[0];
                }
            } else {
                recordList._proxy.data = list;
            }
            recordList._.syncLength(recordList);
            for (const oldRecord of oldRecords) {
                oldRecord._.uses.delete(recordList);
                store._.ADD_QUEUE("onDelete", recordList._.owner, recordList._.name, oldRecord);
                const inverse = getInverse(recordList);
                if (inverse) {
                    store._.updateFields(oldRecord, {
                        [inverse]: [["DELETE", recordList._.owner]],
                    });
                }
            }
            for (const newRecordProxy of newRecordsProxy) {
                const newRecord = newRecordProxy._raw;
                newRecord._.uses.add(recordList);
                store._.ADD_QUEUE("onAdd", recordList._.owner, recordList._.name, newRecord);
                const inverse = getInverse(recordList);
                if (inverse) {
                    store._.updateFields(newRecord, { [inverse]: [["ADD", recordList._.owner]] });
                }
            }
        });
    }
    /** @param {(a: R, b: R) => boolean} func */
    sort(func) {
        const recordList = this._raw;
        const recordListProxy = this;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListSort() {
            recordList._store._.sortRecordList(recordListProxy, func);
            return recordListProxy;
        });
    }
    /** @param {...R[]|...RecordList[R]} collections */
    concat(...collections) {
        const recordListProxy = this;
        return recordListProxy.data
            .map((localId) => recordListProxy._store.recordByLocalId.get(localId))
            .concat(...collections.map((c) => [...c]));
    }
    /**
     * @param {...R}
     * @returns {R|R[]} the added record(s)
     */
    add(...records) {
        const recordList = this._raw;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListAdd() {
            if (isOne(recordList)) {
                const last = records.at(-1);
                if (isRecord(last) && recordList.data.includes(last._raw.localId)) {
                    return last;
                }
                return recordList._.insert(
                    recordList,
                    last,
                    function recordListAddInsertOne(record) {
                        if (record.localId !== recordList.data[0]) {
                            recordList.splice.call(recordList._proxy, 0, 1, record);
                        }
                    }
                );
            }
            const res = [];
            for (const val of records) {
                if (isRecord(val) && recordList.data.includes(val.localId)) {
                    continue;
                }
                const rec = recordList._.insert(
                    recordList,
                    val,
                    function recordListAddInsertMany(record) {
                        if (recordList.data.indexOf(record.localId) === -1) {
                            recordList.push.call(recordList._proxy, record);
                        }
                    }
                );
                res.push(rec);
            }
            return res.length === 1 ? res[0] : res;
        });
    }
    /** @param {...R}  */
    delete(...records) {
        const recordList = this._raw;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListDelete() {
            for (const val of records) {
                recordList._.insert(
                    recordList,
                    val,
                    function recordListDelete_Insert(record) {
                        const index = recordList.data.indexOf(record.localId);
                        if (index !== -1) {
                            recordList.splice.call(recordList._proxy, index, 1);
                        }
                    },
                    { mode: "DELETE" }
                );
            }
        });
    }
    clear() {
        const recordList = this._raw;
        const store = recordList._store;
        return store.MAKE_UPDATE(function recordListClear() {
            while (recordList.data.length > 0) {
                recordList.pop.call(recordList._proxy);
            }
        });
    }
    /** @yields {R} */
    *[Symbol.iterator]() {
        const recordListProxy = this;
        for (const localId of recordListProxy.data) {
            yield recordListProxy._store.recordByLocalId.get(localId);
        }
    }
    /** @param {number} index */
    at(index) {
        // this custom implement of "at" is slightly faster than auto-calling unimplement array method
        const recordListProxy = this;
        return recordListProxy._store.recordByLocalId.get(recordListProxy.data.at(index));
    }
}
