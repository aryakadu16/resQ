import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth, requireTenant);

analyticsRouter.get('/summary', async (req, res, next) => {
  try {
    const businessId = req.tenant!.businessId;
    const [totalShipments, rtoShipments, totalNdr, eligibleNdr, resolvedNdr, totalConversations] = await prisma.$transaction([
      prisma.shipment.count({ where: { businessId } }),
      prisma.shipment.count({ where: { businessId, status: 'RTO_CONFIRMED' } }),
      prisma.ndrRecord.count({ where: { businessId } }),
      prisma.ndrRecord.count({ where: { businessId, eligible: true } }),
      prisma.ndrRecord.count({ where: { businessId, status: 'RESOLVED' } }),
      prisma.conversation.count({ where: { businessId } }),
    ]);

    const rtoRate = totalShipments > 0 ? Number(((rtoShipments / totalShipments) * 100).toFixed(2)) : null;
    const recoveryRate = eligibleNdr > 0 ? Number(((resolvedNdr / eligibleNdr) * 100).toFixed(2)) : null;
    const contactRate = eligibleNdr > 0 ? Number(((totalConversations / eligibleNdr) * 100).toFixed(2)) : null;

    res.json({
      counts: { totalShipments, rtoShipments, totalNdr, eligibleNdr, resolvedNdr, totalConversations },
      rates: { rtoRate, recoveryRate, contactRate },
      note: 'Derived strictly from stored operational records; null indicates no eligible baseline records yet.',
    });
  } catch (err) { next(err); }
});
