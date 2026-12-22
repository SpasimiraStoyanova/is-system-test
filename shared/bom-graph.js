// ============================================================================
// shared/bom-graph.js — Чисти функции за обхождане на BOM граф със защита от цикли
// Предотвратява stack overflow при циклични връзки в таблица bom.
// ============================================================================
(function (global) {
    if (global.MesBomGraph) return;

    function hasDescendantMatching(rootId, childMap, nodeMap, predicate) {
        if (!rootId || !childMap || typeof predicate !== 'function') return false;
        const visited = new Set([String(rootId)]);
        const stack = Array.isArray(childMap[rootId]) ? [...childMap[rootId]] : [];

        while (stack.length > 0) {
            const cId = stack.pop();
            const key = String(cId);
            if (visited.has(key)) continue;
            visited.add(key);

            const child = nodeMap ? nodeMap[cId] : undefined;
            if (predicate(child, cId)) return true;

            const nextChildren = childMap[cId];
            if (Array.isArray(nextChildren)) {
                for (let i = 0; i < nextChildren.length; i++) {
                    if (!visited.has(String(nextChildren[i]))) {
                        stack.push(nextChildren[i]);
                    }
                }
            }
        }
        return false;
    }

    function collectDescendants(rootId, childMap, maxDepth = 50) {
        const result = [];
        if (!rootId || !childMap) return result;
        const visited = new Set([String(rootId)]);
        const queue = [{ id: rootId, depth: 0 }];

        while (queue.length > 0) {
            const { id, depth } = queue.shift();
            if (depth >= maxDepth) continue;
            const children = childMap[id];
            if (!Array.isArray(children)) continue;
            for (let i = 0; i < children.length; i++) {
                const cId = children[i];
                const key = String(cId);
                if (visited.has(key)) continue;
                visited.add(key);
                result.push(cId);
                queue.push({ id: cId, depth: depth + 1 });
            }
        }
        return result;
    }

    global.MesBomGraph = Object.freeze({
        hasDescendantMatching,
        collectDescendants
    });
})(window);
