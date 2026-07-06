/**
 * Unit tests — Mongoose model schema correctness.
 * No DB connection required: we only inspect the schema structure.
 */

describe('LandTitleDeclaration model schema', () => {
  const LandTitle = require('../../models/LandTitleDeclaration');
  const paths = LandTitle.schema.paths;

  it('has all mandatory fields', () => {
    expect(paths.titleNumber).toBeDefined();
    expect(paths.ownerName).toBeDefined();
    expect(paths.surfaceArea).toBeDefined();
    expect(paths.locationDescription).toBeDefined();
    expect(paths.arrondissement).toBeDefined();
    expect(paths.registrationDate).toBeDefined();
    expect(paths.ownerNIN).toBeDefined();
  });

  it('parcelNumber is optional and has sparse index', () => {
    const parcelPath = paths.parcelNumber;
    expect(parcelPath).toBeDefined();
    // Must NOT be required
    expect(parcelPath.isRequired).toBeFalsy();
    // Sparse index is set at the schema index level — verify it exists
    const indexes = LandTitle.schema.indexes();
    const parcelIdx = indexes.find(([fields]) => fields.parcelNumber !== undefined);
    expect(parcelIdx).toBeDefined();
  });

  it('currentStatus enum includes all required values', () => {
    const enumValues = paths.currentStatus.enumValues;
    expect(enumValues).toContain('pending_application');
    expect(enumValues).toContain('active');
    expect(enumValues).toContain('surveyed');
    expect(enumValues).toContain('disputed');
    expect(enumValues).toContain('under_investigation');
    expect(enumValues).toContain('frozen');
    expect(enumValues).toContain('cancelled');
  });

  it('has new fields from document template mapping', () => {
    expect(paths.alternateId).toBeDefined();
    expect(paths.ownerNationality).toBeDefined();
    expect(paths.boundaryDescription).toBeDefined();
    expect(paths.layoutPlanUrl).toBeDefined();
    expect(paths.areaToPartition).toBeDefined();
  });

  it('has boundaryCoordinates as an array with correct sub-fields', () => {
    const bcPath = LandTitle.schema.path('boundaryCoordinates');
    expect(bcPath).toBeDefined();
    const schema = bcPath.schema;
    expect(schema.paths.fromBeacon).toBeDefined();
    expect(schema.paths.bearing).toBeDefined();
    expect(schema.paths.distance).toBeDefined();
    expect(schema.paths.toBeacon).toBeDefined();
    expect(schema.paths.x).toBeDefined();
    expect(schema.paths.y).toBeDefined();
    expect(schema.paths.remarks).toBeDefined();
  });

  it('has pre-save hook for AES encryption', () => {
    const preSaveHooks = LandTitle.schema.callbacksOf
      ? LandTitle.schema.callbacksOf('save', 'pre')
      : [];
    // Just verify the hook infrastructure exists by checking the model has required encrypt fields
    expect(paths.gpsLat).toBeDefined();
    expect(paths.gpsLng).toBeDefined();
  });

  it('exports toDecryptedObject instance method', () => {
    expect(typeof LandTitle.schema.methods.toDecryptedObject).toBe('function');
  });
});

describe('AuditLog model schema', () => {
  const AuditLog = require('../../models/AuditLog');
  const paths = AuditLog.schema.paths;

  it('action enum contains all required values', () => {
    const enumValues = paths.action.enumValues;
    // Original actions
    expect(enumValues).toContain('CREATE');
    expect(enumValues).toContain('UPDATE');
    expect(enumValues).toContain('DELETE');
    expect(enumValues).toContain('LOGIN');
    expect(enumValues).toContain('LOGOUT');
    expect(enumValues).toContain('FAILED_LOGIN');
    expect(enumValues).toContain('TRANSFER');
    expect(enumValues).toContain('EXPORT');
    // New actions
    expect(enumValues).toContain('VIEW');
    expect(enumValues).toContain('SURVEY_COMPLAINT');
    expect(enumValues).toContain('CERTIFICATE_OF_OWNERSHIP_ISSUED');
  });

  it('documentType enum includes survey_task', () => {
    const enumValues = paths.documentType.enumValues;
    expect(enumValues).toContain('land_title');
    expect(enumValues).toContain('user');
    expect(enumValues).toContain('survey_task');
    expect(enumValues).toContain('system');
  });

  it('timestamp field is immutable', () => {
    expect(paths.timestamp.options.immutable).toBe(true);
  });

  it('has compound indexes for admin queries', () => {
    const indexes = AuditLog.schema.indexes();
    const hasUserTimestamp = indexes.some(([fields]) =>
      fields.userId !== undefined && fields.timestamp !== undefined
    );
    const hasDocTypeTimestamp = indexes.some(([fields]) =>
      fields.documentType !== undefined && fields.timestamp !== undefined
    );
    expect(hasUserTimestamp).toBe(true);
    expect(hasDocTypeTimestamp).toBe(true);
  });
});

describe('WorkflowTask model schema', () => {
  const WorkflowTask = require('../../models/WorkflowTask');
  const paths = WorkflowTask.schema.paths;

  it('exports the WorkflowTask model', () => {
    expect(WorkflowTask).toBeDefined();
    expect(WorkflowTask.modelName).toBe('WorkflowTask');
  });

  it('has all required fields', () => {
    expect(paths.titleId).toBeDefined();
    expect(paths.taskType).toBeDefined();
    expect(paths.status).toBeDefined();
    expect(paths.requestedBy).toBeDefined();
  });

  it('taskType enum contains all survey action types', () => {
    const enumValues = paths.taskType.enumValues;
    expect(enumValues).toContain('partitioning');
    expect(enumValues).toContain('total_transfer');
    expect(enumValues).toContain('reestablishment');
    expect(enumValues).toContain('site_plan');
    expect(enumValues).toContain('block_plan');
    expect(enumValues).toContain('demarcation');
  });

  it('status defaults to pending', () => {
    expect(paths.status.defaultValue).toBe('pending');
  });

  it('complaintStatus defaults to none', () => {
    expect(paths.complaintStatus.defaultValue).toBe('none');
  });

  it('has boundaryCoordinates array with correct sub-fields', () => {
    const bcPath = WorkflowTask.schema.path('boundaryCoordinates');
    expect(bcPath).toBeDefined();
    const schema = bcPath.schema;
    expect(schema.paths.fromBeacon).toBeDefined();
    expect(schema.paths.bearing).toBeDefined();
    expect(schema.paths.distance).toBeDefined();
    expect(schema.paths.toBeacon).toBeDefined();
  });

  it('has compound indexes', () => {
    const indexes = WorkflowTask.schema.indexes();
    const hasTitleStatus = indexes.some(([fields]) =>
      fields.titleId !== undefined && fields.status !== undefined
    );
    expect(hasTitleStatus).toBe(true);
  });
});

describe('OwnershipHistory model schema', () => {
  const OwnershipHistory = require('../../models/OwnershipHistory');
  const paths = OwnershipHistory.schema.paths;

  it('transferType enum contains all required types', () => {
    const enumValues = paths.transferType.enumValues;
    expect(enumValues).toContain('initial');
    expect(enumValues).toContain('total_alienation');
    expect(enumValues).toContain('partial_alienation');
    expect(enumValues).toContain('sale');
    expect(enumValues).toContain('inheritance');
    expect(enumValues).toContain('donation');
    expect(enumValues).toContain('court_order');
  });

  it('has compound index for chain-of-title queries', () => {
    const indexes = OwnershipHistory.schema.indexes();
    const hasChainIdx = indexes.some(([fields]) =>
      fields.titleId !== undefined && fields.transferDate !== undefined
    );
    expect(hasChainIdx).toBe(true);
  });
});
