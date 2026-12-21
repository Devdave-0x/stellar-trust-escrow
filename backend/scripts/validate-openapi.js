import { fileURLToPath } from 'url';
import path from 'path';
import { parse as load } from 'yaml';
import fs from 'fs/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverPath = path.join(__dirname, '..', 'server.js');
const openapiPath = path.join(__dirname, '..', 'openapi.yaml');

function normalizePathForComparison(pathStr) {
  return pathStr.replace(/:([^/]+)/g, '{$1}');
}

function extractRoutes(layer, basePath = '') {
  const routes = [];
  if (layer.route) {
    // This is a direct route
    const methods = Object.keys(layer.route.methods).map((m) => m.toUpperCase());
    const fullPath = normalizePathForComparison(basePath + layer.route.path);
    for (const method of methods) {
      routes.push({ method, path: fullPath });
    }
  } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
    // This is a nested router
    let routerPrefix = '';
    if (layer.regexp) {
      // Extract the base path from the router's regex
      const regexStr = layer.regexp.source;
      if (regexStr.startsWith('^\\/')) {
        // Remove the regex-specific parts like (\/(?=\/|$))?
        routerPrefix = regexStr
          .replace(/^\^\\\//, '/')
          .replace(/\\\//g, '/')
          .replace(/\(\?:.*$/, '')
          .replace(/\$$/, '');
      }
    }
    const newBasePath = basePath + routerPrefix;
    for (const subLayer of layer.handle.stack) {
      routes.push(...extractRoutes(subLayer, newBasePath));
    }
  }
  return routes;
}

function extractRoutesFromExpressApp(app) {
  const routes = [];
  if (app._router && app._router.stack) {
    for (const layer of app._router.stack) {
      routes.push(...extractRoutes(layer));
    }
  }
  return routes;
}

function getOperation(openapi, pathStr, method) {
  const pathItem = openapi.paths && openapi.paths[pathStr];
  if (!pathItem) return null;
  return pathItem[method.toLowerCase()] || null;
}

function getResponseCodes(operation) {
  if (!operation || !operation.responses) return [];
  return Object.keys(operation.responses);
}

function hasHeader(operation, headerName) {
  if (!operation) return false;
  const lower = headerName.toLowerCase();
  const params = [
    ...(operation.parameters || []),
    ...((openapiParameters) => openapiParameters)([]),
  ];
  const allParams = params.concat(
    (operation.parameters || []).filter((p) => p && p.in === 'header')
  );
  return allParams.some(
    (p) => p && p.in === 'header' && String(p.name || '').toLowerCase() === lower
  );
}

function hasQueryParam(operation, paramName) {
  if (!operation || !Array.isArray(operation.parameters)) return false;
  const lower = paramName.toLowerCase();
  return operation.parameters.some(
    (p) => p && p.in === 'query' && String(p.name || '').toLowerCase() === lower
  );
}

function operationMentions(operation, needle) {
  if (!operation) return false;
  const haystack = JSON.stringify(operation).toLowerCase();
  return haystack.includes(needle.toLowerCase());
}

function validateContractDetails(openapi) {
  const errors = [];

  const requireResponses = (pathStr, method, codes) => {
    const op = getOperation(openapi, pathStr, method);
    if (!op) {
      errors.push(`${method.toUpperCase()} ${pathStr}: operation is missing from spec`);
      return;
    }
    const present = getResponseCodes(op);
    for (const code of codes) {
      if (!present.includes(String(code))) {
        errors.push(
          `${method.toUpperCase()} ${pathStr}: missing documented response ${code}`
        );
      }
    }
  };

  // #1072 Notifications refund recovery path: idempotency key header + responses
  const refundPath = '/api/notifications/refund-recovery';
  const refundOp = getOperation(openapi, refundPath, 'post');
  if (!refundOp) {
    errors.push(`POST ${refundPath}: refund recovery operation is missing from spec`);
  } else {
    if (!hasHeader(refundOp, 'Idempotency-Key')) {
      errors.push(
        `POST ${refundPath}: missing Idempotency-Key header parameter documentation`
      );
    }
  }
  requireResponses(refundPath, 'post', ['200', '201', '409', '422', '503']);

  // #1077 / #1078 Search paths: timeout/retry params, 408/429/503, cache invalidation notes
  const searchPaths = ['/api/search', '/api/search/suggestions'];
  for (const searchPath of searchPaths) {
    const op = getOperation(openapi, searchPath, 'get');
    if (!op) {
      errors.push(`GET ${searchPath}: operation is missing from spec`);
      continue;
    }
    if (!hasQueryParam(op, 'timeout')) {
      errors.push(`GET ${searchPath}: missing timeout query parameter documentation`);
    }
    if (!hasQueryParam(op, 'retry')) {
      errors.push(`GET ${searchPath}: missing retry query parameter documentation`);
    }
    if (!operationMentions(op, 'cache invalidation')) {
      errors.push(`GET ${searchPath}: missing cache invalidation documentation note`);
    }
  }
  requireResponses('/api/search', 'get', ['408', '429', '503']);
  requireResponses('/api/search/suggestions', 'get', ['408', '429', '503']);

  // #1079 Users paths: cache invalidation notes + 503 response
  const usersPaths = ['/api/users', '/api/users/{id}'];
  for (const usersPath of usersPaths) {
    const op = getOperation(openapi, usersPath, 'get');
    if (!op) {
      errors.push(`GET ${usersPath}: operation is missing from spec`);
      continue;
    }
    if (!operationMentions(op, 'cache invalidation')) {
      errors.push(`GET ${usersPath}: missing cache invalidation documentation note`);
    }
  }
  requireResponses('/api/users', 'get', ['503']);
  requireResponses('/api/users/{id}', 'get', ['503']);

  return errors;
}

async function main() {
  try {
    console.log('Extracting Express routes...');
    const { default: app } = await import(serverPath);
    const expressRoutes = extractRoutesFromExpressApp(app);
    console.log(`Found ${expressRoutes.length} Express routes`);
    // Uncomment to debug:
    // console.log('Express routes:', expressRoutes);

    console.log('\nExtracting OpenAPI paths...');
    const yamlContent = await fs.readFile(openapiPath, 'utf8');
    const openapi = load(yamlContent);
    const openapiRoutes = [];
    for (const [path, methods] of Object.entries(openapi.paths || {})) {
      for (const method of Object.keys(methods)) {
        openapiRoutes.push({ method: method.toUpperCase(), path });
      }
    }
    console.log(`Found ${openapiRoutes.length} OpenAPI paths`);
    // Uncomment to debug:
    // console.log('OpenAPI paths:', openapiRoutes);

    const routeKey = (r) => `${r.method}:${r.path}`;
    const expressRouteSet = new Set(expressRoutes.map(routeKey));
    const openapiRouteSet = new Set(openapiRoutes.map(routeKey));

    const undocumented = expressRoutes.filter((r) => !openapiRouteSet.has(routeKey(r)));
    const ghost = openapiRoutes.filter((r) => !expressRouteSet.has(routeKey(r)));

    let hasErrors = false;

    if (undocumented.length > 0) {
      hasErrors = true;
      console.log('\n❌ Undocumented routes (in code but not in spec):');
      undocumented.forEach((r) => console.log(`  ${r.method} ${r.path}`));
    }

    if (ghost.length > 0) {
      hasErrors = true;
      console.log('\n❌ Ghost endpoints (in spec but not in code):');
      ghost.forEach((r) => console.log(`  ${r.method} ${r.path}`));
    }

    const contractErrors = validateContractDetails(openapi);

    if (contractErrors.length > 0) {
      hasErrors = true;
      console.log('\n❌ Missing contract documentation details:');
      contractErrors.forEach((msg) => console.log(`  ${msg}`));
    }

    if (!hasErrors) {
      console.log('\n✅ All routes are documented and valid!');
    } else {
      console.log('\n❌ Found discrepancies!');
      process.exit(1);
    }
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

main();
