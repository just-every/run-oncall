// Validate the same company answers before the local build and on the Worker.
// These selections travel with the installation. Passwords stay in private setup answers.
export function firstServices(content = {}) {
  const { services = [] } = content;
  if (!Array.isArray(services) || services.length > 64)
    throw Error('company.services must be a list of at most 64 on-call services.');
  const text = (value, field, max) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max)
      throw Error(`company.services: ${field} needs 1 to ${max} characters.`);
    return value.trim();
  };
  return services.map(service => {
    if (!service || typeof service !== 'object' || Array.isArray(service) ||
        Object.keys(service).some(key => !['name', 'environment', 'runbook'].includes(key)))
      throw Error('Each company.services entry takes name, environment and runbook.');
    const { runbook: steps = [], environment = 'production' } = service;
    if (!Array.isArray(steps) || steps.length > 30) throw Error('A service takes at most 30 runbook steps.');
    return { name: text(service.name, 'name', 200), environment: text(environment, 'environment', 100),
      runbook: steps.map(step => text(step, 'runbook step', 500)) };
  });
}

export function restoreAdministrator(content = {}) {
  const id = content.restoreAdministratorId;
  if (id === undefined) return;
  if (typeof id !== 'string' || !id.trim() || id.trim() !== id || id.length > 100 || /[\x00-\x1f]/.test(id))
    throw Error('company.restoreAdministratorId must be the exact archived administrator ID.');
  return id;
}

export function peopleLinks(content = {}) {
  const { peopleLinks: links = [] } = content;
  if (!Array.isArray(links) || links.length > 64)
    throw Error('company.peopleLinks takes at most 64 Business person and member ID pairs.');
  const people = new Set(), members = new Set();
  for (const link of links) {
    if (!link || typeof link !== 'object' || Object.keys(link).length !== 2 ||
        ![link.businessId, link.memberId].every(id => typeof id === 'string' && id.length && id.length <= 256 && id === id.trim() && !/[\x00-\x1f]/.test(id)) ||
        people.has(link.businessId) || members.has(link.memberId))
      throw Error('Each company.peopleLinks entry needs a unique exact businessId and memberId.');
    people.add(link.businessId);
    members.add(link.memberId);
  }
  return links;
}
