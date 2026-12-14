import type {
  Currency,
  LocalizedText,
  PaymentSettings,
  ResolvedSettings,
  ServicePointKind,
  SettingsDocument,
  StaffAction,
  StaffRole,
} from '@qr/domain';

export interface Me {
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
  readonly memberships: readonly {
    readonly tenantId: string;
    readonly name: string;
    readonly role: StaffRole;
  }[];
  readonly tenant: { readonly id: string; readonly name: string } | null;
  readonly role: StaffRole | null;
  readonly permissions: readonly StaffAction[];
}

export interface StaffSession {
  readonly id: string;
  readonly tenantId: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly current: boolean;
}

export interface InvitationView {
  readonly role: StaffRole;
  readonly expiresAt: string;
  readonly signInRequired: boolean;
}

export interface PageDto<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface BrandDto {
  readonly id: string;
  readonly name: string;
  readonly theme: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface BranchDto {
  readonly id: string;
  readonly brandId: string;
  readonly name: string;
  readonly currency: Currency;
  readonly timeZone: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface AreaDto {
  readonly id: string;
  readonly branchId: string;
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface PointDto {
  readonly id: string;
  readonly branchId: string;
  readonly areaId: string | null;
  readonly kind: ServicePointKind;
  readonly label: LocalizedText;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface QrLinkDto {
  readonly id: string;
  readonly pointId: string;
  readonly state: 'ACTIVE' | 'REVOKED';
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly version: number;
}

export interface CreatedQrLinkDto extends QrLinkDto {
  readonly token?: string;
  readonly tokenShown: boolean;
}

export type SettingsScope = 'tenant' | 'branch' | 'area' | 'point';

/**
 * What GET/PUT /settings resolve for a node. `payment` adds the online payment settings from the
 * same resolution the database uses for a point (ledger_point_payment); the panel never resolves
 * ancestors itself.
 */
export interface AdminResolvedSettings extends Omit<ResolvedSettings, 'payment'> {
  readonly payment: ResolvedSettings['payment'] & PaymentSettings;
}

export interface AdminSettingsDto {
  readonly scope: SettingsScope;
  readonly id: string;
  readonly version: number;
  readonly document: SettingsDocument;
  readonly effective: AdminResolvedSettings;
  readonly effectiveVersion: string;
}

export interface ProductDto {
  readonly id: string;
  readonly name: LocalizedText;
  readonly description: LocalizedText | null;
  readonly taxRateBp: number;
  readonly station: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly orderable?: boolean;
  readonly unsatisfiedGroupIds?: readonly string[];
}

export interface ProductOptionGroupDto {
  readonly groupId: string;
  readonly position: number;
  readonly version: number;
  readonly createdAt: string;
}

export interface OptionGroupDto {
  readonly id: string;
  readonly name: LocalizedText;
  readonly min: number;
  readonly max: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly sellableChoices?: number;
  readonly satisfiable?: boolean;
}

export interface OptionChoiceDto {
  readonly groupId: string;
  readonly id: string;
  readonly name: LocalizedText;
  readonly position: number;
  readonly priceDeltaMinor: number;
  readonly productId: string | null;
  readonly available: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface MenuDto {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface MenuSectionDto {
  readonly menuId: string;
  readonly id: string;
  readonly name: LocalizedText;
  readonly position: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface MenuItemDto {
  readonly menuId: string;
  readonly productId: string;
  readonly sectionId: string;
  readonly position: number;
  readonly priceMinor: number;
  readonly available: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface MenuChoiceOverrideDto {
  readonly menuId: string;
  readonly groupId: string;
  readonly choiceId: string;
  readonly priceDeltaMinor: number | null;
  readonly available: boolean | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type BindingScope = 'branch' | 'area' | 'point';

export interface MenuBindingDto {
  readonly scope: BindingScope;
  readonly scopeId: string;
  readonly menuId: string;
  readonly version: number;
  readonly createdAt: string;
}

export interface MemberDto {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: StaffRole;
  readonly state: 'ACTIVE' | 'DISABLED';
  readonly joinedAt: string;
  readonly lastSeenAt: string | null;
  readonly version: number;
}

export type InvitationState = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

export interface InvitationDto {
  readonly id: string;
  readonly email: string;
  readonly role: StaffRole;
  readonly invitedBy: string;
  readonly state: InvitationState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}
