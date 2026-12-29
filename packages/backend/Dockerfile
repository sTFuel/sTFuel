# Stage 1: Build
FROM node:18-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies (including dev dependencies for build)
# If package-lock.json doesn't exist, npm ci will fail, so we use npm install as fallback
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# Copy TypeScript config and create standalone version
# The backend tsconfig extends the root one, so we create a standalone version
COPY tsconfig.json ./tsconfig.backend.json
# Create standalone tsconfig.json with all necessary options
RUN echo '{' > tsconfig.json && \
    echo '  "compilerOptions": {' >> tsconfig.json && \
    echo '    "target": "ES2022",' >> tsconfig.json && \
    echo '    "module": "commonjs",' >> tsconfig.json && \
    echo '    "lib": ["ES2022"],' >> tsconfig.json && \
    echo '    "outDir": "./dist",' >> tsconfig.json && \
    echo '    "rootDir": "./src",' >> tsconfig.json && \
    echo '    "strict": true,' >> tsconfig.json && \
    echo '    "esModuleInterop": true,' >> tsconfig.json && \
    echo '    "skipLibCheck": true,' >> tsconfig.json && \
    echo '    "forceConsistentCasingInFileNames": true,' >> tsconfig.json && \
    echo '    "resolveJsonModule": true,' >> tsconfig.json && \
    echo '    "declaration": true,' >> tsconfig.json && \
    echo '    "declarationMap": true,' >> tsconfig.json && \
    echo '    "sourceMap": true,' >> tsconfig.json && \
    echo '    "experimentalDecorators": true,' >> tsconfig.json && \
    echo '    "emitDecoratorMetadata": true,' >> tsconfig.json && \
    echo '    "strictPropertyInitialization": false,' >> tsconfig.json && \
    echo '    "types": ["node"]' >> tsconfig.json && \
    echo '  },' >> tsconfig.json && \
    echo '  "include": ["src/**/*"],' >> tsconfig.json && \
    echo '  "exclude": ["node_modules", "dist", "**/*.test.ts"]' >> tsconfig.json && \
    echo '}' >> tsconfig.json

# Copy source code
COPY src/ ./src/

# Build TypeScript and copy GraphQL schema
RUN npm run build

# Stage 2: Runtime
FROM node:18-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install only production dependencies
# If package-lock.json doesn't exist, npm ci will fail, so we use npm install as fallback
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && npm cache clean --force

# Copy compiled code from builder
COPY --from=builder /app/dist ./dist

# Copy GraphQL schema file (needed at runtime)
COPY --from=builder /app/src/graphql/schema.graphql ./dist/graphql/schema.graphql

# Copy ABI JSON files (needed at runtime)
COPY --from=builder /app/src/contracts/nodeManager.abi.json ./dist/contracts/nodeManager.abi.json
COPY --from=builder /app/src/contracts/stfuel.abi.json ./dist/contracts/stfuel.abi.json

# Copy .env from the build context if it exists. Runtime environment variables
# (via -e or --env-file) override it. package.json is listed because COPY fails
# when nothing matches.
COPY package.json .env* ./

# Create non-root user for security
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

# Change ownership of app directory
RUN chown -R nodejs:nodejs /app

# Switch to non-root user
USER nodejs

# Expose the port the app runs on
EXPOSE 4000

# Health check using GraphQL endpoint
# Uses Node.js to check if server responds (200 or 400 both indicate server is up)
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:' + (process.env.PORT || 4000) + '/graphql', (r) => process.exit(r.statusCode >= 200 && r.statusCode < 500 ? 0 : 1)).on('error', () => process.exit(1))"

# Start the application
# Run node directly so it receives the stop signal
CMD ["node", "dist/index.js"]

