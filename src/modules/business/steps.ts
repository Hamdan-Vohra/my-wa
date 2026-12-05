/**
 * Provisioning step keys and their labels. Client-safe (no server imports):
 * the wizard and the tenant page use it to label live progress.
 */
export const STEP_LABELS: Record<string, string> = {
    create_database: "Create tenant database",
    create_db_user: "Create database user (read/write rows only)",
    apply_migrations: "Create tables",
    verify_tenant_access: "Check the tenant user can connect",
    link_session: "Link WhatsApp number (business mode, private data removed)",
    create_business: "Register business",
    seed_business: "Save facilities, hours, pricing, payments & messages",
    generate_slots: "Generate bookable time slots",
};

export const stepLabel = (key: string) => STEP_LABELS[key] ?? key.replace(/_/g, " ");

export const RUN_KIND_LABELS: Record<string, string> = {
    CREATE_TENANT: "Create tenant",
    ADD_BUSINESS: "Add business",
    MIGRATE: "Upgrade schema",
    DROP_TENANT: "Delete tenant",
};
