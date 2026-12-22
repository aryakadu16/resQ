# Local Setup & Deployment

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env with your PostgreSQL DATABASE_URL and a strong SESSION_SECRET

# 3. Generate Prisma client & run migrations
npm run prisma:generate
npm run prisma:migrate:dev -- --name init

# 4. Seed demo workspace (optional)
npm run prisma:seed

# 5. Start development server
npm run dev
# API: http://localhost:4000/api/v1/health
# Docs: http://localhost:4000/api/v1/docs

# 6. Build & run tests
npm run typecheck
npm run build
npm test
```
