import { PrismaClient, UserRole, PaymentType, ShipmentStatus, NdrReasonCategory, NdrStatus, ConversationStatus, MessageSenderType, RecoveryOutcome, IntegrationProvider, IntegrationStatus, OnboardingStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

const prisma = new PrismaClient();
const hashPhone = (phone: string) => crypto.createHash('sha256').update(phone).digest('hex');

async function main() {
  const passwordHash = await bcrypt.hash('ResqDemo@2026!', 12);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@apexd2c.example' },
    update: {},
    create: {
      email: 'admin@apexd2c.example',
      passwordHash,
      fullName: 'Arya Kadu',
      emailVerified: true,
    },
  });

  const business = await prisma.business.upsert({
    where: { slug: 'apex-d2c-global' },
    update: {},
    create: {
      name: 'Apex D2C Global',
      slug: 'apex-d2c-global',
      contactEmail: 'ops@apexd2c.example',
      industry: 'D2C Retail',
      monthlyOrderVolume: '10,000 - 50,000',
      onboardingStatus: OnboardingStatus.COMPLETED,
    },
  });

  await prisma.businessSettings.upsert({
    where: { businessId: business.id },
    update: {},
    create: { businessId: business.id, aiEnabled: true, allowReschedule: true, allowAddressCorrection: true },
  });

  await prisma.businessMembership.upsert({
    where: { businessId_userId: { businessId: business.id, userId: admin.id } },
    update: {},
    create: { businessId: business.id, userId: admin.id, role: UserRole.BUSINESS_ADMIN },
  });

  const c1 = await prisma.customer.upsert({
    where: { businessId_phoneHash: { businessId: business.id, phoneHash: hashPhone('+919876544120') } },
    update: {},
    create: {
      businessId: business.id,
      fullName: 'R. Sharma',
      phoneMasked: '+91 ••••• •4120',
      phoneHash: hashPhone('+919876544120'),
      preferredLanguage: 'hinglish',
    },
  });

  const s1 = await prisma.shipment.upsert({
    where: { businessId_awbNumber: { businessId: business.id, awbNumber: 'AWB-8849201' } },
    update: {},
    create: {
      businessId: business.id,
      customerId: c1.id,
      awbNumber: 'AWB-8849201',
      orderId: 'ORD-44912',
      courier: 'Delhivery',
      paymentType: PaymentType.COD,
      orderValue: 2499.0,
      addressLine: 'Sector 14, Gurugram',
      pincode: '122001',
      deliveryAttempts: 2,
      status: ShipmentStatus.IN_RECOVERY,
    },
  });

  const ndr1 = await prisma.ndrRecord.upsert({
    where: { businessId_externalEventId: { businessId: business.id, externalEventId: 'SEED-NDR-3092' } },
    update: {},
    create: {
      businessId: business.id,
      shipmentId: s1.id,
      externalEventId: 'SEED-NDR-3092',
      reasonCategory: NdrReasonCategory.CUSTOMER_UNAVAILABLE,
      rawReason: 'Customer Unavailable',
      attemptNumber: 2,
      eligible: true,
      status: NdrStatus.IN_PROGRESS,
    },
  });

  const existingConv = await prisma.conversation.findFirst({ where: { shipmentId: s1.id } });
  if (!existingConv) {
    const conv = await prisma.conversation.create({
      data: {
        businessId: business.id,
        shipmentId: s1.id,
        customerId: c1.id,
        language: 'hinglish',
        status: ConversationStatus.AI_ACTIVE,
      },
    });
    await prisma.message.createMany({
      data: [
        { conversationId: conv.id, senderType: MessageSenderType.AI, body: 'Hi R. Sharma, Delhivery could not complete delivery for AWB-8849201. When can we re-attempt?' },
        { conversationId: conv.id, senderType: MessageSenderType.CUSTOMER, body: 'Kal 3 baje ke baad deliver kar dena. Gate 2 ke paas call kar lena.' },
      ],
    });
  }

  await prisma.recoveryCase.upsert({
    where: { idempotencyKey: 'SEED-REC-8849201' },
    update: {},
    create: {
      businessId: business.id,
      shipmentId: s1.id,
      ndrRecordId: ndr1.id,
      idempotencyKey: 'SEED-REC-8849201',
      detectedIntent: 'RESCHEDULE_WITH_LANDMARK',
      outcome: RecoveryOutcome.PENDING,
    },
  });

  await prisma.integrationConfig.upsert({
    where: { businessId_provider: { businessId: business.id, provider: IntegrationProvider.WHATSAPP_META } },
    update: {},
    create: { businessId: business.id, provider: IntegrationProvider.WHATSAPP_META, displayName: 'WhatsApp Business (Meta)', status: IntegrationStatus.NOT_CONFIGURED },
  });

  console.log('Seed completed cleanly.');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
