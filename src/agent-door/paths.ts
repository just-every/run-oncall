// Mirrors the shared agent door's HTTP mount. Oncall adds no custom MCP paths.
export function isAgentPath(path: string) {
  return path === '/mcp' ||
    path === '/.well-known/oauth-protected-resource' ||
    path === '/.well-known/oauth-protected-resource/mcp' ||
    path === '/api/rer/agent-access/revoke' ||
    path === '/api/rer/agent-grants' ||
    path === '/api/rer/native-approval-read' ||
    path === '/api/rer/agent-decisions' ||
    path === '/api/rer/agent-sponsor-binding' ||
    path === '/api/rer/agent-policy' ||
    path === '/api/rer/standing-approvals-read' ||
    path === '/agents' ||
    path === '/agents/keys' ||
    path.startsWith('/agents/api/') ||
    /^\/agents\/(?:approvals|standing)\/[^/]+$/.test(path);
}
