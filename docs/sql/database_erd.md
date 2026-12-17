
# WDP301 — Full-Field MongoDB Database Diagram (Verified Live)

> [!IMPORTANT]
> Đã quét **100% các fields thực tế** từ **7 MongoDB instances** (`127.0.0.1:27018`–`27024`), không rút gọn cột nào.
> File Draw.io đầy đủ tất cả 75 collections & 100% fields: [WDP301_MongoDB_ERD.drawio](file:///Users/tranhongphuoc/WDP301/docs/sql/WDP301_MongoDB_ERD.drawio)

## 1. `wdp301_auth` (Port 27018)

```mermaid
erDiagram
    users {
        ObjectId _id PK
        String email
        String passwordHash
        String fullName
        String role
        Boolean isActive
        Boolean isEmailVerified
        Date createdAt
        Date updatedAt
        String address
        String phone
        Null_or_String branchId FK
        Int accumulatedPoints
        Array allergicIngredients
        Array_or_Array_String allergicMedicines
        Array_or_Array_String allergies
        Int annualLeaveBalance
        Int baseSalary
        Array_or_Array_Object biometricDevices
        Int certificateAllowance
        Array_or_Array_String chronicConditions
        Boolean hasCompletedHealthOnboarding
        String isApproved
        Boolean isBranchPIC
        Boolean isTwoFactorEnabled
        Int points
        String tier
        Int usedAnnualLeave
        Null_or_String branchName
        Null_or_String highestDegree
        Null_or_String practiceCertificateNumber
        Array_or_Array_String loyaltyOperationKeys
        Object newsletter
        String targetGroup
        String department
        Null bloodType
        Null medicalNotes
        Boolean privacyAgreed
        String privacyPolicyVersion
        Date privacyAgreedAt
    }
    verificationtokens {
        ObjectId _id PK
        String token
        String type
        Date expiresAt
        Boolean isUsed
        String userId FK
        Date createdAt
        Date updatedAt
    }
    users ||--o{ verificationtokens : "userId"
```

## 2. `wdp301_orders` (Port 27020)

```mermaid
erDiagram
    marketingcampaigns {
        ObjectId _id PK
        String code
        Int budget
        String channel
        Array_Object costs
        Date endDate
        String name
        String notes
        Date startDate
        String status
        Int totalCost
        Array_String voucherCodes
    }
    orders {
        ObjectId _id PK
        Int orderCode
        String patientName
        String patientPhone
        String shippingAddress
        Array_Object items
        Int totalAmount
        String paymentMethod
        String paymentStatus
        String type
        String payosPaymentLinkId
        Date createdAt
        Date updatedAt
        Int earnedPoints
        Int pointsDiscount
        Int redeemedPoints
        Int voucherDiscount
        String branchId FK
        String voucherCode
        String patientEmail
        String userId FK
        String note
        String notes
        String customerRole
        String role
        Boolean isGuest
        Boolean isAiAssisted
        String soldBy
        String pharmacistId
        Boolean auditFlag
        Int cashierVoucherDailyCount
        String idempotencyKey
    }
    salesorders {
        ObjectId _id PK
        String prescriptionId FK
        String prescriptionCode
        Array_Object items
        Int totalAmount
        String paymentMethod
        String type
        String patientName
        String patientPhone
        String soldBy
        Date createdAt
        Date updatedAt
        String branchId FK
        Array_or_Array_Object exchanges
        Array_or_Array_Object returns
        Int orderCode
        Int redeemedPoints
        Int earnedPoints
        String customerRole
        String role
        Boolean isGuest
        Int voucherDiscount
        Boolean auditFlag
        Int cashierVoucherDailyCount
        String nationalFacilityCode
        String nationalSyncStatus
        String nationalSyncMessage
        String retentionPolicy
        Int retentionYears
        String storageTier
        Boolean legalHold
        Date nationalSyncedAt
        Date retentionExpiresAt
        String nationalSyncCode
        String pharmacistId
    }
    vouchers {
        ObjectId _id PK
        String code
        String discountType
        Int discountValue
        Int minOrderValue
        Date startDate
        Date expiryDate
        Int_or_Null usageLimit
        Int usedCount
        Boolean isActive
        Date createdAt
        Date updatedAt
        Int maxDiscountValue
        Date endDate
        Int maxDiscountAmount
        Int minOrderAmount
        String name
        String ruleType
        Object buyCondition
        Object giftReward
    }
    orders ||--o{ salesorders : "orderCode"
    vouchers ||--o{ orders : "voucherCode"
    marketingcampaigns ||--o{ vouchers : "voucherCodes"
```

## 3. `wdp301_user` (Port 27019) — Core HR, Branch & Audit

```mermaid
erDiagram
    attendances {
        ObjectId _id PK
        ObjectId employeeId FK
        String date
        String shiftId FK
        String branchId FK
        Int checkInDistanceMeters
        Double_or_Null checkInLatitude
        Double_or_Null checkInLongitude
        Date_or_Null checkInTime
        Double_or_Null checkOutLatitude
        Double_or_Null checkOutLongitude
        Date_or_Null checkOutTime
        Date createdAt
        String employeeName
        String employeeRole
        Boolean isMockLocation
        String note
        String shiftName
        String status
        Date updatedAt
        Null_or_ObjectId handoverId FK
        Boolean isHandoverCompleted
        Boolean isHandoverSubmitted
    }
    audit_logs {
        ObjectId _id PK
        String auditEventId
        String correlationId
        String requestId
        Null sessionId
        Null_or_String userId FK
        String username
        String role
        Null_or_String branchId FK
        String module
        String actionCode
        String actionName
        String eventType
        Null_or_String entityType
        Null_or_String entityId
        Null_or_String entityName
        Null entityVersion
        Null diff
        String summary
        Object payload
        String endpoint
        String method
        String ip
        String userAgent
        String browser
        String os
        String device
        String status
        String severity
        Null_or_String error
        String retentionPolicy
        Int retentionYears
        String storageTier
        Boolean legalHold
        Date createdAt
        Date retentionExpiresAt
        Date updatedAt
    }
    branches {
        ObjectId _id PK
        String branchCode
        String name
        String address
        String image
        String status
        String manager
        String contact
        Object stats
        Array_or_Array_Object alerts
        Date createdAt
        Date updatedAt
        Int checkInRadiusMeters
        Double latitude
        Double longitude
        String gppNumber
        Date gppExpiryDate
        String managerId
    }
    leave_requests {
        ObjectId _id PK
        String branchId FK
        ObjectId requesterId FK
        String requesterName
        String requesterRole
        String leaveType
        String shiftDate
        String shiftId FK
        String shiftName
        String startTime
        String endTime
        Int shiftsCount
        String reason
        Null_or_String attachmentUrl
        String status
        Null_or_String managerId
        Null_or_String managerName
        Null_or_String managerNote
        Date_or_Null managerRespondedAt
        Boolean isWarningGppUnderstaffed
        Null_or_String cancelReason
        Date_or_Null cancelledAt
        Date createdAt
        Date updatedAt
    }
    payrolls {
        ObjectId _id PK
        String branchId FK
        Int month
        Int year
        Null approvedAt
        Null approvedBy
        ObjectId calculatedBy
        String calculatedByName
        Date createdAt
        Array_Object items
        String notes
        Null paidAt
        String status
        Null submittedAt
        Null submittedBy
        Int totalGross
        Int totalNet
        Date updatedAt
        Int mealAllowanceRate
    }
    shift_handovers {
        ObjectId _id PK
        String branchId FK
        String shiftId FK
        String shiftName
        String handoverDate
        ObjectId outgoingPharmacistId
        String outgoingPharmacistName
        Null incomingPharmacistId
        Null incomingPharmacistName
        ObjectId attendanceId FK
        Int openingFloat
        Int systemCashSales
        Int systemDigitalSales
        Int systemOrderCount
        Int pettyExpenses
        Int expectedCashAmount
        Int actualCashAmount
        Int cashDiscrepancy
        String discrepancyReason
        Object cashDenominations
        Int retainedFloatForNextShift
        Int safeDropAmount
        Array_or_Array_Object controlledDrugsHandover
        String pendingOrdersNote
        String generalShiftNotes
        String status
        Date submittedAt
        Null acceptedAt
        String managerOrPeerNote
        Date createdAt
        Date updatedAt
    }
    shift_swap_requests {
        ObjectId _id PK
        String branchId FK
        String requesterId FK
        String requesterName
        Date requesterShiftDate
        String requesterShiftId
        String requesterShiftName
        String targetId FK
        String targetName
        Date targetShiftDate
        String targetShiftId
        String targetShiftName
        String reason
        String status
        Date createdAt
        Date updatedAt
        Date targetRespondedAt
        String targetResponse
        String managerId
        Date managerRespondedAt
        String managerResponse
        String targetRejectReason
    }
    staff_transfer_requests {
        ObjectId _id PK
        String employeeId FK
        String employeeName
        String employeeEmail
        String fromBranchId FK
        String toBranchId FK
        String requesterId FK
        String requesterName
        String status
        String note
        Date createdAt
        Date updatedAt
        Date resolvedAt
        String resolvedBy
        String responseNote
    }
    staffcertificates {
        ObjectId _id PK
        ObjectId userId FK
        String userFullName
        String userEmail
        String branchId FK
        String certificateType
        String certificateNumber
        String issuedBy
        String issueDate
        Null_or_String expiryDate
        String purpose
        String frontImageUrl
        Null_or_String backImageUrl
        String status
        String rejectionReason
        Int monthlyAllowance
        Boolean isBranchPIC
        Null_or_ObjectId verifiedBy
        Null_or_String verifiedByName
        Date_or_Null verifiedAt
        Date submittedAt
        Date createdAt
        Date updatedAt
    }
    work_schedules {
        ObjectId _id PK
        Null_or_String branchId FK
        Date weekStart
        Array_or_Array_Object assignments
        Date createdAt
        String publishedBy
        String status
        Date updatedAt
        Date weekEnd
        Date publishedAt
    }
    work_shifts {
        ObjectId _id PK
        String branchId FK
        String name
        String startTime
        String endTime
        String color
        Boolean isActive
        Date createdAt
        Date updatedAt
    }
    branches ||--o{ attendances : "branchId"
    branches ||--o{ shift_handovers : "branchId"
    branches ||--o{ payrolls : "branchId"
    branches ||--o{ leave_requests : "branchId"
    branches ||--o{ shift_swap_requests : "branchId"
    branches ||--o{ work_schedules : "branchId"
    branches ||--o{ work_shifts : "branchId"
    branches ||--o{ staffcertificates : "branchId"
    branches ||--o{ staff_transfer_requests : "from/toBranchId"
    attendances ||--o| shift_handovers : "attendanceId / handoverId"
    work_shifts ||--o{ attendances : "shiftId"
    branches ||--o{ audit_logs : "branchId"
```

## 4. `wdp301_user` (Port 27019) — Customer, Feedback & Email

```mermaid
erDiagram
    branch_feedbacks {
        ObjectId _id PK
        String orderId FK
        String orderCode
        String branchId FK
        String branchName
        String customerPhone
        String customerName
        String customerTier
        Int rating
        Array_String tags
        String comment
        Array images
        Int rewardPointsEarned
        String issuedVoucherCode
        Boolean isNegative
        String status
        Date createdAt
        Date updatedAt
        Object resolution
    }
    carts {
        ObjectId _id PK
        String userId FK
        Array_or_Array_Object items
        Date createdAt
        Date updatedAt
    }
    customer_segments {
        ObjectId _id PK
        String phone
        Int avgOrderValue
        String customerType
        Int fScore
        String fullName
        Date lastEvaluatedAt
        Date lastOrderDate
        Int mScore
        Date_or_Null predictedRefillDate
        String primaryBranchId FK
        Int rScore
        Int recencyDays
        String recommendedVoucher
        String rfmScoreStr
        String segment
        Int totalOrders12M
        Int totalSpent12M
    }
    emailcampaigns {
        ObjectId _id PK
        String title
        String subject
        String bannerUrl
        String greetingText
        String mainContentHtml
        String ctaButtonText
        String ctaButtonUrl
        String targetAudience
        String sendMode
        Date scheduledAt
        String status
        Array featuredProducts
        Object stats
        Date createdAt
        Date updatedAt
        Date startedAt
        Date completedAt
        String termsAndConditions
        ObjectId_or_String createdBy
        String preheader
        String voucherCode
        String discountSummary
        Date_or_Null promotionEndDate
    }
    emaildeliverylogs {
        ObjectId _id PK
        ObjectId campaignId FK
        String email
        Int attempts
        Date createdAt
        String customerName
        String status
        String unsubscribeToken
        Date updatedAt
        ObjectId userId FK
        Null_or_String lastError
        String resendMessageId
        Date sentAt
    }
    staff_notifications {
        ObjectId _id PK
        String recipientId FK
        String branchId FK
        String type
        String title
        String message
        String relatedId
        Boolean isRead
        Date createdAt
        Date updatedAt
    }
    wishlists {
        ObjectId _id PK
        String userId FK
        Array_or_Array_Object items
        Date createdAt
        Date updatedAt
    }
    emailcampaigns ||--o{ emaildeliverylogs : "campaignId"
```

## 5. `wdp301_inventory` (Port 27021) — Catalog, Batches & Warehouse

```mermaid
erDiagram
    branch_inventories {
        ObjectId _id PK
        String medicineId FK
        String branchId FK
        String batchNo
        Date expDate
        Int stock
        String status
        Date createdAt
        Date updatedAt
        Object cabinetLocation
        Int importPrice
        Int openedStock
    }
    branch_stock_balances {
        ObjectId _id PK
        String medicineId FK
        String branchId FK
        Date createdAt
        Date lastSyncedAt
        Int reservedStock
        Int safetyStock
        String status
        Int totalStock
        Date updatedAt
    }
    branchpricelists {
        ObjectId _id PK
        String branchId FK
        String medicineId FK
        Date createdAt
        Boolean isActive
        Int retailPrice
        Date updatedAt
        Int_or_Null wholesalePrice
        Array_or_Array_Object wholesaleTiers
        String updatedBy
        Int minStock
    }
    inventorychecks {
        ObjectId _id PK
        String checkCode
        String status
        Array_Object items
        String performedBy
        String notes
        Date createdAt
        Date updatedAt
        String branchId FK
        String nationalSyncStatus
        String nationalFacilityCode
        String nationalSyncCode
        String nationalSyncMessage
        Date nationalSyncedAt
        Date approvedAt
        String approvedBy
    }
    inventorytransactions {
        ObjectId _id PK
        String type
        String medicineId FK
        String medicineName
        String batchNo
        Int quantityChange
        Int stockBefore
        Int stockAfter
        String referenceId
        String referenceType
        String performedBy
        String notes
        Date createdAt
        Date updatedAt
        String batchId FK
        String branchId FK
        Int reservedBefore
        Int reservedAfter
        Boolean gs1Scanned
    }
    medicinebatches {
        ObjectId _id PK
        String medicineId FK
        String batchNo
        Date expDate
        Int stock
        String status
        Date createdAt
        Date updatedAt
        String branchId FK
        Int importPrice
        Int openedStock
        Int reservedQty
        Object location
    }
    medicinelocations {
        ObjectId _id PK
        String medicineId FK
        String medicineName
        String unit
        String zone
        String rack
        Int shelf
        Int bin
        Int maxCapacity
        Date createdAt
        Date updatedAt
        String binStatus
        Int currentStock
    }
    medicines {
        ObjectId _id PK
        String name
        String link
        String image
        Array_or_Array_String images
        String cong_dung
        String cach_dung
        String tac_dung_phu
        String luu_y
        String bao_quan
        Object thong_tin_chi_tiet
        String category
        String source
        String drug_classification
        String status
        String unit
        String supplierId FK
        String active_ingredient
        String dosage_form
        String manufacturer
        Int price
        String registration_number
        String barcode
        String sku
        Int stock
        Array_or_Array_Object priceTiers
        Int reorderPoint
        Int safetyStock
        Int openedBoxUnits
        Date updatedAt
        Array_or_Array_Object units
        String baseUnit
        Int boxCapacity
        String subUnit
        Array_or_Array_String aliases
        String batchNo
        String country_of_origin
        Date expiry_date
        String importer_address
        String importer_name
        String storage_condition
        String nationalDrugId
        String nationalLastUpdateTime
        Int prescription_status
        Int special_control_type
        Boolean is_medicine
        String national_drug_code
        String national_drug_id
        String national_sync_status
        Date national_synced_at
        Double_or_Int averageRating
        Int reviewCount
        Array_Object prices
        Boolean is_prescription
        Boolean requires_consultation
        Array routes
        Date createdAt
        Array_Object batches
        String genericName
        Int originalId
    }
    medicines ||--o{ medicinebatches : "medicineId"
    medicines ||--o{ medicinelocations : "medicineId"
    medicines ||--o{ branch_inventories : "medicineId"
    medicines ||--o{ branch_stock_balances : "medicineId"
    medicines ||--o{ branchpricelists : "medicineId"
    medicines ||--o{ inventorytransactions : "medicineId"
    medicinebatches ||--o{ inventorytransactions : "batchId"
```

## 6. `wdp301_inventory` (Port 27021) — Procurement, Dispatch & IoT

```mermaid
erDiagram
    dispatchorders {
        ObjectId _id PK
        String dispatchCode
        String type
        String status
        String fromBranchId FK
        String referenceId
        String referenceCode
        String toBranchId FK
        String toBranchName
        Boolean hasControlledDrugs
        String createdBy
        String createdByName
        Array_Object pickingList
        Array_Object picks
        Array returnLogs
        Array_String toteCodes
        Int totalPicked
        Boolean isStale
        String notes
        Int version
        Date createdAt
        Date updatedAt
        String approvalNote
        Date approvedAt
        String approvedBy
        String approvedByName
        String approvedByRole
        Date lastActivityAt
        String toteCode
        String toteId FK
        Date stagedAt
        String stagedBy
        Date dispatchedAt
        String dispatchedBy
        String dispatchedByName
        Object handoverRecipient
        String stockTransferCode
        String stockTransferId FK
    }
    goodsreceiptnotes {
        ObjectId _id PK
        String poId FK
        Array_Object items
        Int totalAmount
        String status
        String receivedBy
        Date createdAt
        Date updatedAt
        String discrepancyReason
        String nationalSyncStatus
        String nationalFacilityCode
        String nationalSyncCode
        String nationalSyncMessage
        Date nationalSyncedAt
        String branchId FK
    }
    inspection_records {
        ObjectId _id PK
        String receiptId
        String receiptItemId
        String medicineId FK
        Int expectedQty
        Int aiCount
        Int_or_Null actualQty
        Int difference
        String status
        String evidenceImage
        Object rawAiResponse
        Null_or_String verifiedBy
        Date createdAt
        Date verifiedAt
    }
    inspectionrecords {
        ObjectId _id PK
        String grnId FK
        Array_Object items
        String status
        String inspectedBy
        Date createdAt
        Date updatedAt
        String approvedBy
    }
    prescriptions {
        ObjectId _id PK
        String prescriptionCode
        String patientName
        Int patientAge
        String patientGender
        String patientPhone
        String doctorName
        String doctorSpecialty
        String hospitalName
        String hospitalCode
        Array_Object items
        String status
        Date updatedAt
        Date createdAt
    }
    processedrequests {
        ObjectId _id PK
        String idempotencyKey
        String action
        String dispatchOrderId FK
        Object responseSnapshot
        Date processedAt
        Date createdAt
        Date updatedAt
    }
    product_reviews {
        ObjectId _id PK
        String medicineId FK
        String medicineName
        String orderId FK
        String orderCode
        String userId FK
        String reviewerName
        String reviewerPhone
        Int rating
        String comment
        Array_or_Array_String images
        Array_String tags
        String status
        Boolean isVerifiedPurchase
        Int helpfulCount
        Date createdAt
        Date updatedAt
    }
    purchaseorders {
        ObjectId _id PK
        String supplierId FK
        Array_Object items
        Int totalAmount
        String status
        String createdBy
        Date createdAt
        Date updatedAt
        Int expectedIncoming
        String paymentType
        String linkedPrId
        Array_or_Array_String linkedPrCodes
        Array_or_Array_String linkedPrIds
        String poCode
        String branchId FK
    }
    purchaserequisitions {
        ObjectId _id PK
        String prCode
        String branchId FK
        String branchName
        Array_Object items
        String reason
        String notes
        String status
        String createdBy
        Date createdAt
        Date updatedAt
        String consolidatedBy
        Date approvedAt
        String approvedBy
        Boolean isUrgent
        Boolean isAiGenerated
        Int totalEstimatedCost
        Boolean isManagerResponsible
    }
    quotas {
        ObjectId _id PK
        String branchId FK
        String branchName
        String cycle
        Int totalBudget
        Int usedAmount
        String status
        String note
        Date createdAt
        Date updatedAt
    }
    reports {
        ObjectId _id PK
        String reportCode
        String name
        String type
        String format
        String size
        String status
        String author
        String downloadUrl
        String branchId FK
        Date createdAt
        Date updatedAt
    }
    requestforquotations {
        ObjectId _id PK
        String rfqCode
        Date createdAt
        Date deadline
        Array_Object items
        Int minShelfLifeMonths
        String notes
        Array_or_Array_Object quotations
        Int requiredPaymentTermDays
        String status
        Array_Object targetSuppliers
        String title
        Date updatedAt
        Date awardedAt
        String awardedSupplierId
        String awardedSupplierName
        String branchId FK
        String createdBy
        String createdByName
        String awardedPoId
    }
    sensor_stations {
        ObjectId _id PK
        String deviceId FK
        String name
        String targetType
        String targetId FK
        Int tempMin
        Int tempMax
        Int humMax
        Boolean isActive
        Date createdAt
        Date updatedAt
        Object lastMetrics
        Date lastSeenAt
    }
    sensor_telemetries {
        ObjectId _id PK
        String deviceId FK
        String targetType
        String targetId FK
        Int timestamp
        Date measuredAt
        Int seq
        Object metrics
        Object diagnostics
        Object status
        Date createdAt
        Date updatedAt
    }
    stocktransfers {
        ObjectId _id PK
        String transferCode
        String prId FK
        String prCode
        String fromBranchId FK
        String toBranchId FK
        String toBranchName
        Array_Object items
        String status
        String shippedBy
        Date shippedAt
        Date createdAt
        Date updatedAt
        Date receivedAt
        String receivedBy
        Array outOfStockMedicineIds
        String notes
    }
    totes {
        ObjectId _id PK
        String toteCode
        Date createdAt
        Null currentDispatchCode
        Null currentDispatchOrderId
        String label
        Null lockedAt
        Null lockedBy
        String status
        Date updatedAt
    }
    purchaserequisitions ||--o{ stocktransfers : "prId"
    stocktransfers ||--o{ dispatchorders : "stockTransferId"
    totes ||--o{ dispatchorders : "toteId"
    dispatchorders ||--o{ processedrequests : "dispatchOrderId"
    purchaseorders ||--o{ goodsreceiptnotes : "poId"
    goodsreceiptnotes ||--o{ inspectionrecords : "grnId"
    goodsreceiptnotes ||--o{ inspection_records : "receiptId"
    requestforquotations ||--o| purchaseorders : "awardedPoId"
    prescriptions ||--o{ product_reviews : "orderId"
    sensor_stations ||--o{ sensor_telemetries : "deviceId"
```

## 7. `wdp301_supplier` (Port 27022)

```mermaid
erDiagram
    suppliercredittransactions {
        ObjectId _id PK
        String supplierId FK
        String type
        Int amount
        Int balanceBefore
        Int balanceAfter
        String referenceId
        String referenceType
        Date dueDate
        String notes
        String performedBy
        Date createdAt
        Date updatedAt
    }
    suppliers {
        ObjectId _id PK
        String name
        String contact_info
        String business_registration_number
        String gdp_certificate_number
        Date gdp_expiry_date
        String status
        Date createdAt
        Date updatedAt
        String contactPerson
        String phone
        Object salesRep
        Int creditLimit
        Int currentDebt
        Int paymentTermDays
    }
    suppliers ||--o{ suppliercredittransactions : "supplierId"
```

## 8. `wdp301_gateway` (Port 27023)

```mermaid
erDiagram
    chat_sessions {
        ObjectId _id PK
        String user_id
        String session_id
        Double created_at
        Array_Object messages
        String title
        Double updated_at
    }
    consultation_audio_records {
        ObjectId _id PK
        String consultationId
        String branchId FK
        String audioUrl
        Int audioDuration
        String transcription
        Object aiOriginalSuggestion
        Object pharmacistFinalDecision
        Boolean pharmacistAgreement
        Object pharmacistInfo
        String status
        Date createdAt
        Date updatedAt
        String auditCode
    }
    device_tokens {
        ObjectId _id PK
        String pushToken
        Null_or_String branchId FK
        Date createdAt
        String deviceModel
        Boolean isActive
        Date lastActiveAt
        String platform
        String role
        String tokenType
        Date updatedAt
        String userId FK
    }
    iot_alerts {
        ObjectId _id PK
        String alertCode
        String deviceId FK
        String stationName
        String targetType
        String targetId FK
        String metricType
        Double_or_Int currentValue
        Int thresholdValue
        String severity
        String status
        Date triggeredAt
        Date createdAt
        Date updatedAt
    }
    notifications {
        ObjectId _id PK
        String type
        String targetRoom
        String message
        Array_or_Array_String readBy
        String poId FK
        String grnId FK
        Int itemsCount
        Int totalAmount
        String receivedBy
        Date createdAt
        Date updatedAt
        String prId FK
        String prCode
        String branchId FK
        String branchName
        String createdBy
        String supplierName
        String transferId
        String transferCode
        String dispatchOrderId FK
        String dispatchCode
        String approvedBy
    }
    prescription_ocr_logs {
        ObjectId _id PK
        String scanId
        String branchId FK
        Array_String imageUrls
        Object patient
        Object doctor
        Array_Object rawExtractedItems
        Array_Object pharmacistAdjustedItems
        Boolean hasAdjustments
        String adjustmentSummary
        Double confidenceScore
        Object pharmacistInfo
        String status
        Date createdAt
        Date updatedAt
        String auditCode
    }
    sensor_stations {
        string empty_collection
    }
    sensor_stations ||--o{ iot_alerts : "deviceId"
```

## 9. `wdp301_national_pharma` (Port 27024)

```mermaid
erDiagram
    national_drugs {
        ObjectId _id PK
        String id
        String active_pharmaceutical_ingredient
        String approval_date
        String drug_group_id
        Date_or_String expiry_date
        String last_update_time
        Object manufacturer
        String name
        Null old_registration_number
        Array_Object packagings
        Int prescription_status
        String registration_number
        Array_Object routes
        ObjectId source_medicine_id FK
        Int special_control_type
        String strength
        Date updatedAt
    }
    national_facilities {
        ObjectId _id PK
        String facility_code FK
        String address
        String branch_code
        String facility_type
        Boolean gpp_certified
        Boolean gsp_certified
        String manager_name
        String name
        String phone
        String practice_license_code
        String status
        String tax_code
        Date updatedAt
    }
    national_transactions {
        ObjectId _id PK
        String transaction_id
        String transaction_type
        String transaction_date
        String reason
        Null_or_String supplier_id
        Null source_store_id
        Null source_warehouse_id
        Null_or_String target_store_id
        Null_or_String target_warehouse_id
        String reference_number
        String practice_license_code
        String facility_code FK
        String note
        Array_Object items
        String status
        String processing_status
        Date created_at
        Boolean is_violation
        Null_or_String violation_reason
        Null store_id
        Null warehouse_id
    }
    national_facilities ||--o{ national_transactions : "facility_code"
```
