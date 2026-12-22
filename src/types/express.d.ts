import { UserRole } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      auth?: {
        userId: string;
        email: string;
        fullName: string;
        sessionId: string;
      };
      tenant?: {
        businessId: string;
        role: UserRole;
      };
    }
  }
}

export {};
