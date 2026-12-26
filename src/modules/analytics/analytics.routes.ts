import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth, requireTenant);

analyticsRouter.get('/summary', async (req, res, next) => {
  try {
    const businessId = req.tenant!.businessId;
    const [
      totalShipments,
      rtoShipments,
      totalNdr,
      eligibleNdr,
      resolvedNdr,
      rescuedShipments,
      totalConversations,
      resolvedConversations,
      resolvedRecords,
    ] = await prisma.$transaction([
      prisma.shipment.count({ where: { businessId } }),
      prisma.shipment.count({ where: { businessId, status: 'RTO_CONFIRMED' } }),
      prisma.ndrRecord.count({ where: { businessId } }),
      prisma.ndrRecord.count({ where: { businessId, eligible: true } }),
      prisma.ndrRecord.count({ where: { businessId, status: 'RESOLVED' } }),
      prisma.shipment.count({ where: { businessId, status: { in: ['RECOVERED', 'DELIVERED'] } } }),
      prisma.conversation.count({ where: { businessId } }),
      prisma.conversation.count({ where: { businessId, status: 'RESOLVED' } }),
      prisma.ndrRecord.findMany({
        where: { businessId, status: 'RESOLVED' },
        select: { detectedAt: true, resolvedAt: true, updatedAt: true },
      }),
    ]);

    const rtoRate = totalShipments > 0 ? Number(((rtoShipments / totalShipments) * 100).toFixed(2)) : null;
    const recoveryRate = eligibleNdr > 0 ? Number(((resolvedNdr / eligibleNdr) * 100).toFixed(2)) : null;
    const contactRate = eligibleNdr > 0 ? Number(((totalConversations / eligibleNdr) * 100).toFixed(2)) : null;
    const rescueRate = totalNdr > 0 ? Number(((rescuedShipments / totalNdr) * 100).toFixed(2)) : null;

    let medianResolutionTimeHours: number | null = null;
    let avgResolutionTimeHours: number | null = null;
    if (resolvedRecords.length > 0) {
      const durationsHours = resolvedRecords
        .map((r) => Math.max(0, ((r.resolvedAt ?? r.updatedAt).getTime() - r.detectedAt.getTime()) / 3_600_000))
        .sort((a, b) => a - b);
      const sum = durationsHours.reduce((acc, v) => acc + v, 0);
      avgResolutionTimeHours = Number((sum / durationsHours.length).toFixed(2));
      const mid = Math.floor(durationsHours.length / 2);
      medianResolutionTimeHours =
        durationsHours.length % 2 === 1
          ? Number(durationsHours[mid].toFixed(2))
          : Number(((durationsHours[mid - 1] + durationsHours[mid]) / 2).toFixed(2));
    }

    res.json({
      counts: {
        totalShipments,
        rtoShipments,
        totalNdr,
        eligibleNdr,
        resolvedNdr,
        rescuedShipments,
        totalConversations,
        resolvedConversations,
      },
      rates: { rtoRate, recoveryRate, contactRate, rescueRate },
      timing: { medianResolutionTimeHours, avgResolutionTimeHours },
      costPerRescuedShipment: null,
      note: 'Derived strictly from stored operational records; null indicates no eligible baseline or cost data yet.',
    });
  } catch (err) {
    next(err);
  }
});