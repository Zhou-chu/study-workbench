import type { ModelType, Registration } from '../../data/configuration-contracts';
import type { DiscoverySelection } from './configuration-store';

export function discoveryOptions(discovery: DiscoverySelection | null | undefined) {
    if (!discovery)
        return { filtered: [], customName: null };
    const models = discovery.value.discovered;
    const query = discovery.search.toLowerCase();
    const entered = discovery.search.trim();
    return {
        filtered: models.filter(model => model.name.toLowerCase().includes(query)),
        customName: entered && !models.some(model => model.name.toLowerCase() === entered.toLowerCase()) ? entered : null,
    };
}

export function toggleDiscoveredNames(selected: readonly string[], visible: readonly string[]) {
    const visibleNames = new Set(visible);
    const selectedNames = new Set(selected);
    return visible.every(name => selectedNames.has(name))
        ? selected.filter(name => !visibleNames.has(name))
        : [...new Set([...selected, ...visible])];
}

export function registrationModels(discovery: DiscoverySelection, provider: string, modelType: ModelType): Registration[] {
    const selected = new Set(discovery.selected);
    const names = discovery.value.discovered.filter(model => selected.has(model.name)).map(model => model.name);
    if (discovery.custom) {
        const { customName } = discoveryOptions(discovery);
        if (customName !== null)
            names.push(customName);
    }
    const unique = new Map<string, string>();
    for (const name of names) {
        const key = name.toLowerCase();
        if (!unique.has(key))
            unique.set(key, name);
    }
    return [...unique.values()].map(name => ({ name, provider, model_type: modelType }));
}
