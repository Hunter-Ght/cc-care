import SwiftUI
import AppKit
import CryptoKit

struct SetupStep: Decodable {let label:String;let state:String}
struct SetupProgress: Decodable {let id:String;let environment:String;let state:String;let ownerRunning:Bool;let next:Int;let total:Int;let steps:[SetupStep];let error:String?}
struct WorkflowRepairPlan:Decodable {let id:String;let workflowID:String;let environment:String;let changes:[String];let binary:String}
enum SetupRun:Equatable {case vzPrepare,strictPrepare,stop,save,prepare,deploy,start}
enum SetupRunSaveKind:Equatable {case privateConnection,transitRefresh,devAcceleration,backend}
/// What one confirmed run covers and how it ended, for the checklist. Presentation only; never admission.
struct SetupRunRecord:Equatable {
    let environment:String
    var steps:[SetupRun]
    var failed:SetupRun? = nil
    var readyPassed=false
    var finished=false
}
struct SetupEvidence:Decodable {let schema:Int;let deploymentCurrent:Bool;let interrupted:Bool;let workflow:SetupProgress?;let preparationCurrent:Bool?;let preparedBrowser:String?;let preparedExtension:String?;let backgroundRuntimeCurrent:Bool?;let deploymentPending:Bool?;let preparationRuntimeCurrent:Bool?;let routeConfirmed:Bool?}


struct EnvironmentAccountStatus {
    let environment:String, state:String, maskedEmail:String, boundMaskedEmail:String, reason:String, checkedAt:String
    let lastMaskedEmail:String, lastCheckedAt:String, displayEmail:String, credentialSource:String
    let accountChanged:Bool
    init?(_ value:[String:Any]) {
        guard let environment=value["environment"] as? String else{return nil}
        displayEmail=value["displayEmail"] as? String ?? ""
        credentialSource=value["credentialSource"] as? String ?? ""
        lastMaskedEmail=value["lastMaskedEmail"] as? String ?? "";lastCheckedAt=value["lastCheckedAt"] as? String ?? "";accountChanged=value["accountChanged"] as? Bool ?? false
        self.environment=environment;state=value["state"] as? String ?? "unavailable"
        maskedEmail=value["maskedEmail"] as? String ?? "";boundMaskedEmail=value["boundMaskedEmail"] as? String ?? ""
        reason=value["reason"] as? String ?? "";checkedAt=value["checkedAt"] as? String ?? ""
    }
    var title:String {switch state {case "signedout","signed-out":return "未发现本地登录资料";case "unbound","match":return accountChanged ? "当前账号已变化":"已读取本地登录账号";case "mismatch":return "当前账号已变化";default:return "本次账号读取失败"}}
    var needsAttention:Bool {state == "unavailable"}
}
struct EnvironmentAccountPreview {
    let id:String,environment:String,maskedEmail:String,previousMaskedEmail:String
    let expiresAt:Double
    init?(_ value:[String:Any]) {
        guard let id=value["id"] as? String,let environment=value["environment"] as? String,let maskedEmail=value["maskedEmail"] as? String,!maskedEmail.isEmpty else{return nil}
        self.id=id;self.environment=environment;self.maskedEmail=maskedEmail;previousMaskedEmail=value["previousMaskedEmail"] as? String ?? ""
        expiresAt=value["expiresAt"] as? Double ?? 0
    }
}
struct EnvironmentIsolationFinding:Identifiable {
    let id:String,label:String,detail:String,path:String
}

struct IndependentEnvironment:Identifiable,Equatable {
    let environment:String
    let label:String
    let state:String
    let configured:Bool
    let running:Bool
    let sessionReasons:[String]
    let uncertainStatus:Bool
    let serviceLoaded:Bool
    let node:String
    let country:String
    let fresh:Bool
    let savedAccount:String
    /// container, native or unknown; read from the bounded catalog, never a launch decision.
    let claudeBackend:String
    var id:String {environment}
    var archived:Bool {state == "archived"}
    var usageLabel:String {uncertainStatus ? "待核实":"使用中"}
    init?(_ value:[String:Any]) {
        guard let name=(value["environment"] ?? value["env"]) as? String,!name.isEmpty else{return nil}
        environment=name;label=(value["label"] as? String).flatMap{$0.isEmpty ? nil:$0} ?? (name=="work" ? "日常工作":name)
        state=value["state"] as? String ?? "saved";configured=value["configured"] as? Bool ?? !["draft","reserved"].contains(state)
        running=(value["running"] as? Bool == true) || (value["busy"] as? Bool == true) || (value["serviceLoaded"] as? Bool == true)
        serviceLoaded=value["serviceLoaded"] as? Bool == true
        let sessions=value["sessions"] as? [[String:Any]] ?? []
        sessionReasons=sessions.compactMap{$0["reason"] as? String}
        uncertainStatus=state=="unavailable" || sessions.contains{["unknown","unverified"].contains($0["kind"] as? String ?? "")}
        node=value["node"] as? String ?? "";country=value["country"] as? String ?? ""
        fresh=value["kind"] as? String == "fresh" || value["identity"] as? String == "generated"
        let account=value["account"] as? [String:Any]
        savedAccount=account?["state"] as? String == "saved" ? (account?["maskedEmail"] as? String ?? ""):""
        claudeBackend=value["claudeBackend"] as? String ?? "unknown"
    }
}
struct EnvironmentSwitchBlocker:Identifiable {
    let environment:String
    let kind:String
    let action:String
    let reason:String
    var id:String {environment+"|"+kind+"|"+action+"|"+reason}
    init?(_ value:[String:Any]) {
        guard let environment=value["environment"] as? String else{return nil}
        self.environment=environment;kind=value["kind"] as? String ?? "session";action=value["action"] as? String ?? "";reason=value["reason"] as? String ?? "仍有专用窗口或保护在运行"
    }
}

@MainActor final class Controller: ObservableObject {
    @Published var output = "第一次使用，请点“开始设置”。以后从这里打开项目就可以。"
    @Published var busy = false
    @Published var page = "开始使用"
    @Published var advancedTab = "配置管理"
    @Published var connectionTab = "概览"
    @Published var claudeTab = "概览"
    @Published var settingsTab = "概览"
    @Published var recoveryTab = "概览"
    /// Where a cross-page link came from; the destination's back row returns there.
    @Published var navOrigin:NavOrigin?
    // Observation times change on every poll. They do not publish; `refreshPresentation` does when what they decide changes.
    var environmentCatalogObservedAt:Date?
    private var catalogWatching=false
    @Published var browserWebOpening=false
    private var browserWebAfterReady:String?
    var environmentLaunchContinuation:[String]?
    private var environmentLaunchAdmitted=false
    @Published var code = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
    @Published var dedicatedEngine = false
    @Published var sharedSetupRequested = false
    @Published var connectionDraft = ConnectionDraft()
    @Published var nodeImportKind:NodeImportKind = .subscription
    @Published var connectionSources:[CachedNodeSource] = []
    @Published var transitImportKind:NodeImportKind = .party
    @Published var transitEditingEnabled=false
    @Published var transitPoolMode=false
    @Published var transitPoolStrategy="fallback"
    @Published var transitSources:[CachedNodeSource] = []
    @Published var transitNodes:[PrivateNodeChoice] = []
    @Published var transitFile=""
    @Published var transitLabel=""
    @Published var transitHash=""
    @Published var transitClient="file"
    @Published var transitNode=""
    @Published var transitNotice=""
    @Published var transitVerifyTLS=false
    var transitReadContext=""
    var connectionSourceCache:[String:[CachedNodeSource]]=[:]
    var transitSourceCache:[String:[CachedNodeSource]]=[:]
    var subscriptionAddingForTransit=false
    @Published var connectionNodes:[PrivateNodeChoice] = []
    @Published var connectionAdapters:[String] = []
    @Published var connectionEngineAvailable = false
    @Published var connectionNotice = ""
    @Published var subscriptionSources:[ClaudeSubscription] = []
    @Published var subscriptionsLoaded = false
    @Published var subscriptionNotice = ""
    @Published var subscriptionImportSerial = 0
    @Published var manualNodes:[ManualStaticProxy] = []
    @Published var manualNodesLoaded = false
    @Published var manualNodeNotice = ""
    @Published var manualNodeImportSerial = 0
    @Published var lastAddedManualNodeID = ""
    var manualNodeAddingForTransit = false
    @Published var privateConnectionPlan:PrivateConnectionPlan? = nil
    @Published var privateEngineReview:PrivateEngineReview? = nil
    @Published var privateRefreshPlan:PrivateConnectionPlan? = nil
    @Published var privateRefreshInterface = ""
    @Published var acknowledgeEndpointDNS = true
    @Published var privateEngineProcessState = ""
    @Published var proxyCertificateWarnings:[String]=[]
    @Published var privateNetworkKind = ""
    @Published var privateNetworkReason = ""
    // Speed, transit health & dev download acceleration (SpeedTools.swift).
    @Published var transitHealth:TransitHealthReport? = nil
    @Published var transitHealthChecking = false
    @Published var transitHealthIssue:String?
    @Published var transitRecoveryPhase:String?
    var transitRecoveryNotified:[String:Double] = [:]
    @Published var requestedRouteSlot:RouteSlot?
    var transitHealthRequest:UUID?
    var transitHealthCheckedAt:[String:Date] = [:]
    var subscriptionDueChecking = false
    var subscriptionDueCheckedAt:[String:Date] = [:]
    @Published var nodeProbeResults:[String:NodeProbeResult] = [:]
    @Published var nodeProbing = false
    var nodeProbeSource = ""
    @Published var transitAutoFollow = false
    @Published var devAcceleration:DevAccelerationStatus? = nil
    @Published var devAccelDraftCategories:Set<String> = []
    @Published var devAccelDraftVia = "host"
    var devAccelDraftDirty = false
    var transitRefreshPlanning = false
    var transitRefreshAutomatic = false
    var transitRefreshPlanID = ""
    var transitRefreshPlanChanged = false
    var devAccelPendingCategories:[String] = []
    var devAccelPendingVia = "host"
    @Published var setupRunSaveKind:SetupRunSaveKind = .privateConnection
    // Upgrade to the isolated container (BackendMigration.swift). The sheet is the confirmation.
    @Published var backendMigrationSheet = false
    @Published var orcaSetupSheet = false
    @Published var orcaStatus:OrcaIntegrationStatus? = nil
    @Published var orcaStatusChecking = false
    @Published var orcaApplying = false
    @Published var orcaApplyNotice = ""
    @Published var orcaApplyError = ""
    @Published var orcaApplyChanges:[String] = []
    var orcaCheckedAt:Date? = nil
    @Published var backendMigrationPlan:BackendMigrationPlan? = nil
    @Published var backendMigrationError = ""
    @Published var backendMigrationReading = false
    @Published var backendMigrationRemoveLogin = true
    @Published var legacyBannerRevision = 0
    /// Follow-ups chosen in the sheet, run one at a time only after the run finished.
    var backendMigrationFollowUps:[String] = []
    var privateRefreshPlanInputs = ""

    var connectionBaseline = ConnectionDraft()
    var connectionProfileStamp = ""
    var privateConnectionPlanInputs = ""
    var privateContinueAfterSave = false
    /// One confirmed run through the rest of setup (private backend): stop, prepare, write, start. See continueSetupRun.
    @Published var setupRun:SetupRun? = nil {
        didSet {
            // Leaving a step without finishing the run means it stopped there.
            guard let old=oldValue,setupRun==nil,var record=setupRunRecord,!record.finished else{return}
            record.failed=old;setupRunRecord=record
        }
    }
    @Published var setupRunRecord:SetupRunRecord? = nil
    /// When a long VM/Linux Claude download expires the 10-min connection preview before `.save`,
    /// automatically re-run the preview and resume saving into the same SetupRun.
    @Published var setupResumeSaveAfterPreview = false
    /// Ordered stop commands for one-click multi-environment switching (strict-stop -> browser-close -> guard stop).
    @Published var environmentSwitchStopQueue:[[String]] = []
    @Published var environmentSwitchBatchActive = false
    var privatePreparePlanID = ""
    var preparationSoftware:[String:String] = [:]
    var connectionReadContext = ""
    var observedImportSourceHashes:[String:String] = [:]
    @Published var workflowRepairPlan:WorkflowRepairPlan? = nil
    @Published var configured = false
    var browserRecheckTarget:String? = nil
    var browserRecheckStage = ""
    var browserRecheckProgram = false
    var browserRecheckObservedAt:Date? = nil
    @Published var setupEvidence:SetupEvidence? = nil
    @Published var journeyEstablished = false
    @Published var journeyInspection:Int? = nil
    /// Where the setup journey was opened from; its back row returns there.
    @Published var journeyReturnPage="连接与保护"
    @Published var preparationIssue=""
    @Published var preparationNoticeRevision=0
    private var preparationCheck:(environment:String,args:[String],input:String?)?
    private var preparationRetry:(environment:String,args:[String],input:String?)?
    private var preparationApproved:[String]?
    /// A confirmed run reads session records before it stops protection, so it never stops Guard
    /// and then fails at a later step because a dedicated window is still open. Guidance only.
    private var runStopCheck:String?
    private var runStopApproved:String?
    /// Set when the current run was started by opt-in transit auto-follow rather than a click.
    var setupRunAutomatic=false
    @Published var hasChecked = false
    @Published var privacyReady = false
    @Published var nonessentialAllowed = false
    @Published var vscodeReady = false
    @Published var browserReady = false
    @Published var claudeBackend = "native"
    @Published var pureContainer = false
    @Published var vscodeOptional = false
    @Published var containerImagePrepared = false
    var isContainerBackend: Bool { claudeBackend == "container" }
    var programsPrepared: Bool { privacyReady && browserReady && (vscodeReady || isContainerBackend) }
    /// The reviewed plugin copy exists. In container mode only its VSCode interface is used; Claude runs in the container.
    var vscodeExtensionAvailable: Bool { !containerPanelSource.isEmpty }
    /// Plugin used for the VSCode panel of a container environment: the container-only pin when it is
    /// ready (newer interface, same version family as the container's Claude), else the native pin.
    var containerPanelSource: String {
        if let p=containerPanelExtension,p.ready,FileManager.default.fileExists(atPath:p.extensionPath) {return p.extensionPath}
        return !extensionPath.isEmpty && FileManager.default.fileExists(atPath:extensionPath) ? extensionPath:""
    }
    enum VSCodePanelFix { case update, prepare, download }
    /// Why the VSCode panel cannot open in container mode, and the one fix. nil when it can (or in native mode).
    var containerVSCodeFix:(title:String,detail:String,fix:VSCodePanelFix,action:String)? {
        guard isContainerBackend,configured,!vscodeReady else {return nil}
        let scope="终端和 Cindy 不受影响。"
        if backgroundNeedsUpdate {return ("CC Care 已更新，VSCode 面板需要重新准备","保护还在用旧程序。退出这个环境的专用窗口后点「更新并重新启动…」，VSCode 面板会一起准备好。"+scope,.update,"更新并重新启动…")}
        if !vscodeExtensionAvailable {return ("还没有 Claude 插件","VSCode 面板需要经过审核的 Claude 插件。可以下载，也可以导入从别的电脑拷来的 .vsix 文件。只用它的界面，Claude 本身仍在隔离容器里运行。"+scope,.download,"去下载或导入")}
        if vscodeOptional {return ("VSCode 面板还没准备","准备后，VSCode 里的 Claude 也在隔离容器里运行，和终端、Cindy 用同一份登录和设备身份。会短暂停止并重新启动保护，节点和账号保留。",.prepare,workbenchCanStop ? "准备并重新启动…":"准备并启动…")}
        return ("VSCode 面板需要重新准备","环境配置或程序有变化，插件校验已失效。重新准备后即可使用，节点和账号保留。"+scope,.prepare,workbenchCanStop ? "重新准备并启动…":"准备并启动…")
    }
    @Published var discoveryComplete = false
    @Published var software: [SoftwareItem] = []
    @Published var scriptConfirmed = false
    @Published var clashSetupPlan:ClashSetupReport? = nil
    @Published var clashSetupManual = false
    @Published var deploymentScriptPreview:ScriptPreviewReference? = nil
    var clashSetupContext = ""
    @Published var associatedScript = ""
    @Published var deploymentPlanID = ""
    @Published var fileChanges: [FileChange] = []
    @Published var deploymentReviewed = false
    @Published var savedNode = ""
    @Published var savedCountry = ""
    @Published var networkRows: [SoftwareItem] = []
    @Published var lastResultTitle = ""
    @Published var resultSummary = ""
    @Published var dataReport:LocalDataReport? = nil
    @Published var readingData:Set<String>=[]
    @Published var dataReadMessages:[String:String]=[:]
    @Published var dataReadDates:[String:Date]=[:]
    var dataReadTickets:[String:UUID]=[:]
    var dataReadProcesses:[String:Process]=[:]
    @Published var storageReport:CareStorageReport? = nil
    @Published var storagePreview:CareStoragePreview? = nil
    @Published var storageSelection:Set<String> = []
    @Published var storageShowProtected = false
    /// Last automatic removal of stale program copies after a finished run (display only).
    @Published var storageAutoPruneNote = ""
    @Published var storageSheet = false
    @Published var dataPreview:LocalDataPreview? = nil
    // The data preview is shown in a sheet; confirming hides it before the confirmation alert.
    @Published var dataSheet = false
    @Published var transferSheet = ""
    @Published var dataChoice = "cache"
    @Published var dataBackup = ""
    @Published var dataAudit:LocalDataAudit? = nil
    @Published var transferPassword = ""
    @Published var transferHistory = true
    @Published var transferSkills = false
    @Published var transferSettings = false
    private var bootstrapped = false
    private var automaticStartup = false
    private var selectingProfile = false
    @Published var env = "work"
    @Published var node = ""
    @Published var nodeProvider = ""
    @Published var nodeChoices:[ProxyNodeItem] = []
    @Published var nodeChoicesLoaded = false
    @Published var savedNodeProvider = ""
    @Published var country = ""
    @Published var socket = ""
    @Published var controllerURL = ""
    @Published var proxyClient = "verge"
    @Published var proxyClients:[ProxyClientItem] = []
    @Published var proxyClientConfirmed = false
    @Published var savedProxyClient = "verge"
    @Published var backgroundLoaded:Bool? = nil
    @Published var backgroundRunning:Bool? = nil
    @Published var backgroundPID:Int? = nil
    @Published var observedGuardPID:Int? = nil
    var backgroundObservedAt:Date? = nil
    private var profileIsDraft = false
    @Published var upstream = "http://127.0.0.1:17899"
    @Published var port = "17900"
    @Published var binary = ""
    @Published var extensionPath = ""
    @Published var managedExtension:ManagedExtension? = nil
    /// Newer plugin interface pinned for container environments only (its bundled Mac program is never run).
    @Published var containerPanelExtension:ManagedExtension? = nil
    @Published var programVersions:ProgramVersionStatus? = nil
    @Published var programReview:ProgramReviewCheck? = nil
    @Published var programReviewChecking=false
    @Published var programReviewProgress=""
    @Published var programReviewResult:ProgramReviewResult? = nil
    var programReviewCheckedAt:Date? = nil
    @Published var programVersionPlan:ProgramVersionPlan? = nil
    var programPreparationAfterSave=false
    var programVersionReadAttempted=false
    @Published var pluginInstallProgress = ""
    @Published var pluginInstallFraction:Double? = nil
    @Published var pluginUpdatePending = false
    @Published var pluginInstallFailed = false
    @Published var revealSetupAdvanced = false
    @Published var toastMessage = ""
    @Published var toastIcon = "checkmark.circle.fill"
    private var toastTask:Task<Void,Never>? = nil
    @Published var detectedUnsupportedVersions:[String] = []
    @Published var script = ""
    @Published var project = ""
    @Published var projects:[ProjectRecord] = []
    let projectStore:ProjectStore
    @Published var firefox = "/Applications/Firefox.app/Contents/MacOS/firefox"
    @Published var deployment = ""
    @Published var secret = ""
    @Published var environments: [String] = []
    @Published var environmentCatalog:[IndependentEnvironment] = []
    @Published var environmentNotice = ""
    @Published var environmentDeletion:EnvironmentDeletionPreview?
    @Published var requestedEnvironment = ""
    @Published var requestedEnvironmentFresh = false
    @Published var environmentSwitchBlockers:[EnvironmentSwitchBlocker] = []
    @Published var environmentLabels:[String:String] = [:]
    @Published var accountStatus:EnvironmentAccountStatus? = nil
    @Published var accountPreview:EnvironmentAccountPreview? = nil
    @Published var accountAttentionRequired = false
    @Published var isolationFindings:[EnvironmentIsolationFinding] = []
    @Published var isolationCheckedProject = ""
    @Published var isolationChecked = false
    @Published var isolationSummary = ""

    @Published var scripts: [String] = []
    @Published var guardState = "尚未检查"
    @Published var privacyState = "尚未检查"
    @Published var vscodeState = "尚未检查"
    @Published var browserCheckOutput = ""
    @Published var browserCheck:BrowserCheckReport? = nil
    @Published var regionReport:RegionReport? = nil
    @Published var protectionReport:ProtectionReport? = nil
    @Published var serviceChecks:[ServiceTransportCheck] = []
    @Published var tlsDiagnosis:TLSDiagnosis? = nil
    // Guard's last failure was a checking service's certificate, not the exit.
    @Published var checkCertificateStage:String? = nil
    @Published var exitProbeFallbackHost:String? = nil
    // The fixed node's certificate did not verify and awaits the user's decision.
    @Published var nodeCertificateFailure:String? = nil
    @Published var nodeCertificateTrust:(node:String,automatic:Bool)? = nil
    // Stepwise private-engine dial failure diagnosis (fixed code + suggestion, no raw logs/IPs).
    @Published var nodeDiagnosisCode:String? = nil
    @Published var nodeDiagnosisTitle:String? = nil
    @Published var nodeDiagnosisSuggestion:String? = nil
    @Published var nodeDiagnosisHop:String? = nil
    @Published var activeTransit:String? = nil
    @Published var transitPoolStrategyLive:String? = nil
    @Published var transitPoolTotal:Int = 0
    func consumeNodeCertificates(_ value:[String:Any]) {
        assign(\.nodeCertificateFailure,(value["certificateFailure"] as? [String:Any])?["node"] as? String)
        let trust=value["certificateTrust"] as? [String:Any]
        let node=trust?["node"] as? String,automatic=node == nil ? nil:(trust?["automatic"] as? Bool ?? false)
        if node != nodeCertificateTrust?.node || automatic != nodeCertificateTrust?.automatic {
            if let node,let automatic {nodeCertificateTrust=(node,automatic)} else {nodeCertificateTrust=nil}
        }
    }
    @Published var protectionObservation:ProtectionObservation? = nil
    @Published var exitHistoryReport:ExitHistory? = nil
    @Published var exitIpLock:ExitIpLockStatus? = nil
    @Published var exitProfile:ExitProfile? = nil
    @Published var regionLanguageChoice="en-US"
    @Published var regionLanguageEdited=false
    @Published var regionLanguagePlan=""
    @Published var protectionRepairID=""
    @Published var protectionRepairChanges:[String]=[]
    @Published var browserTransportMode="compatible"
    /// Last read of Firefox's auto-update switches (read-only file read; written only by the two explicit commands).
    @Published var firefoxUpdates:FirefoxUpdates?
    // Other AI tools through one environment's exit (AppRouting.swift). Global, not per environment.
    @Published var appRouting:AppRoutingStatus?
    @Published var appRoutingDraft:[String:String]=[:]
    @Published var appRoutingPlan:AppRoutingPlan?
    @Published var appRoutingSheet=false
    @Published var appRoutingMessage=""
    @Published var appRoutingNotice=""
    @Published var appRoutingClient=""
    @Published var appRoutingReading=false
    var appRoutingReadAt:Date?
    // Tool exits (ToolExits.swift).
    @Published var toolExits:[ToolExit]=[]
    @Published var toolExitSources:ToolExitSources?
    @Published var toolExitSourcesError=""
    @Published var toolExitEditing:ToolExitEditing?
    @Published var toolExitPlan:ToolExitPlan?
    @Published var toolExitMessage=""
    @Published var toolExitError=""
    @Published var browserTransportChoice="compatible"
    @Published var browserTransportPlan=""
    @Published var browserTransportPreview=""
    @Published var browserFingerprintMode=""
    @Published var browserFingerprintChoice="natural"
    @Published var browserFingerprintPlan=""
    @Published var browserFingerprintPreview=""
    @Published var cliNetworkSandboxMode="standard"
    @Published var gitGuardSummary=""
    @Published var gitGuardFindings:[[String:Any]]=[]
    @Published var browserState = "尚未检查"
    @Published var checkedAt = ""
    @Published var guardExpires: Double = 0
    @Published var lastArgs: [String] = []
    @Published var failed = false
    @Published var loginURL = ""
    @Published var transcript = ""
    @Published var policy = ""
    @Published var history: [String] = []
    @Published var networkService = ""
    @Published var networkServices: [String] = []
    @Published var dnsServers = ""
    @Published var changeDNS = false
    @Published var networkPlan = ""
    @Published var networkBackup = ""
    @Published var networkBackups: [String] = []
    @Published var macNetwork:MacNetworkReport? = nil
    @Published var networkReadAt:Date? = nil
    @Published var networkCheckMessages:[String:String] = [:]
    @Published var networkHistory:[NetworkBackupRecord] = []
    @Published var networkHistoryLoaded = false
    @Published var networkPlanIsRestore = false
    @Published var networkNotice = ""
    @Published var networkNeedsReview = false
    @Published var savedDNSMode = ""
    @Published var cancellable = true
    @Published var workflow: SetupProgress?
    @Published var removalPlan = ""
    @Published var removalCount = 0
    @Published var recoveryID = ""
    @Published var interruptedDeployments: [String] = []
    @Published var recoveryReady = false
    @Published var profilePlanID = ""
    @Published var profileChanges = ""
    @Published var changeFlowPhase = ""
    var configurationBaseline:[String:String] = [:]
    private var profilePlanInputs = ""
    private var pendingReadyCheck = false
    private var preparationFirefox = ""
    private var changeFlowResumePhase = ""
    private var workflowAuto = false
    private var cancelRequested = false
    var operationCancelled:Bool {cancelRequested}
    @Published var pending: [String]? = nil
    @Published var nodes: [String] = []
    @Published var progress = "准备就绪"
    @Published var queue: [[String]] = []
    private var active: Process?
    private var generation = UUID()
    private var runtimePreparation: Task<URL, Error>?
    private var preparedRuntime: URL?
    private var watching = false
    private var lastPresentationSignature=""
    private var presentationClock:Timer?
    var statusRefreshing = false
    @Published var foregroundRefreshPending=false
    // Account display is advisory (0.32.3): a low-frequency background read that
    // never marks the UI busy and never delays the protection status.
    private var accountWatching=false
    private var accountRevision=0
    private var accountCheckedAt:[String:Date]=[:]
    static let accountRefreshInterval:TimeInterval=600
    @Published var recoveryPhase=""
    @Published var recoveryReasonCode=""
    @Published var nextRecheckAt:Date? = nil
    @Published var recoveryWaitReason:String? = nil
    @Published var recoveryEvents:[BackgroundRecoveryEvent]=[]
    @Published var guardReason = ""
    @Published var guardCheckedAt:Date? = nil
    var statusRevision = 0
    private var statusMonitor:Task<Void,Never>?
    private var catalogMonitor:Task<Void,Never>?
    var statusMonitoring:Bool {statusMonitor != nil}

    let defaults:UserDefaults
    private static let hiddenWorkbenchShortcutsKey = "cac.workbench.hiddenShortcuts"
    @Published private var hiddenWorkbenchShortcuts: Set<String> = []
    private let commandSink:(([String])->Void)?
    // Fixtures with a command sink isolate login auto-start away from real ~/Library/LaunchAgents.
    let autoStart:CareAutoStart
    @Published var autoStartState:AutoStartState
    @Published var autoStartMessage=""
    @Published var keepawakeEnabled=false
    @Published var keepawakeBatteryLow=false
    // Strict mode (experimental): the switch is a UI preference only; every
    // strict launch is checked again in the core (strict-container.cjs).
    @Published var strictStatus:StrictStatus?
    @Published var strictBuildProgress=""
    @Published var strictBuildFraction:Double? = nil
    @Published var strictChecking=false
    @Published var appUpdateChecking=false
    @Published var appUpdateDownloading=false
    @Published var appUpdateCleaning=false
    @Published var appUpdateVersion=""
    @Published var appUpdateMessage=""
    @Published var appUpdatePath=""
    @Published var appUpdateAvailable=false
    @Published var appUpdateReused=false
    /// A verified copy of the new App waiting next to the installed one (see app-install.cjs).
    @Published var appUpdateStagedVersion=""
    @Published var appUpdateInstalling=false
    @Published var appUpdateFailureNotice=""
    var appUpdateStagedPath="",appUpdateBackupPath=""
    /// One click on "更新": download, then stage, without another button in between.
    var appUpdateOneClick=false
    var appUpdateQuietChecking=false
    var appUpdateLastQuietCheck:Date?
    @Published var appUpdateCacheCount=0
    @Published var appUpdateCacheBytes:Int64=0
    @Published var appUpdateCacheMountedCount=0
    @Published var appUpdateCacheRoot=""
    @Published var appUpdateCacheRevealPath=""
    var appUpdateStartupCleaned=false
    var strictCheckedAt:Date?
    init(defaults:UserDefaults = .standard, commandSink:(([String])->Void)? = nil, autoStart:CareAutoStart? = nil) {
        self.defaults=defaults;self.commandSink=commandSink;self.projectStore=ProjectStore(defaults:defaults)
        let resolvedAutoStart=autoStart ?? (commandSink==nil ? CareAutoStart():.fixture)
        self.autoStart=resolvedAutoStart
        self.autoStartState=resolvedAutoStart.inspect()
        hiddenWorkbenchShortcuts = Set(defaults.stringArray(forKey: Self.hiddenWorkbenchShortcutsKey) ?? [])
        if let values = defaults.dictionary(forKey:"cac.fields") as? [String:String] {
            for (name,key) in fields { if let value=values[name] { self[keyPath:key]=value } }
        }
        proxyClientConfirmed = (defaults.dictionary(forKey:"cac.fields") as? [String:String])?["proxyClient"] != nil
        environmentLabels=defaults.dictionary(forKey:"cac.environment.labels") as? [String:String] ?? [:]
        requestedEnvironment=defaults.string(forKey:"cac.environment.pending") ?? ""
        requestedEnvironmentFresh=defaults.bool(forKey:"cac.environment.pendingFresh")
        restoreInitialConnectionDraft()
        reloadProjects()
    }
    func isWorkbenchShortcutVisible(_ shortcut: WorkbenchShortcut) -> Bool {
        !hiddenWorkbenchShortcuts.contains(shortcut.rawValue)
    }

    func setWorkbenchShortcutVisible(_ shortcut: WorkbenchShortcut, visible: Bool) {
        var updated = hiddenWorkbenchShortcuts
        if visible { updated.remove(shortcut.rawValue) }
        else { updated.insert(shortcut.rawValue) }
        saveWorkbenchShortcuts(updated)
    }

    func restoreWorkbenchShortcuts() {
        saveWorkbenchShortcuts(hiddenWorkbenchShortcuts.subtracting(WorkbenchShortcut.allCases.map(\.rawValue)))
    }

    private func saveWorkbenchShortcuts(_ updated: Set<String>) {
        guard updated != hiddenWorkbenchShortcuts else { return }
        hiddenWorkbenchShortcuts = updated
        defaults.set(updated.sorted(), forKey: Self.hiddenWorkbenchShortcutsKey)
    }

    var fields: [String:ReferenceWritableKeyPath<Controller,String>] {
        ["env":\.env,"node":\.node,"nodeProvider":\.nodeProvider,"country":\.country,"socket":\.socket,"controllerURL":\.controllerURL,"proxyClient":\.proxyClient,"upstream":\.upstream,"port":\.port,"binary":\.binary,"extension":\.extensionPath,"script":\.script,"project":\.project,"firefox":\.firefox,"secret":\.secret,"policy":\.policy,"code":\.code]
    }
    func save() {
        persistConnectionDraft()
        persistChangeFlow()
        var values = Dictionary(uniqueKeysWithValues:fields.map{($0.key,self[keyPath:$0.value])})
        if !proxyClientConfirmed {values.removeValue(forKey:"proxyClient")}
        defaults.set(values,forKey:"cac.fields")
        var forms = defaults.dictionary(forKey:"cac.forms.v2") as? [String:[String:String]] ?? [:]
        forms[env] = values; defaults.set(forms,forKey:"cac.forms.v2")
    }
    func environmentTitle(_ name:String)->String {environmentCatalog.first{$0.environment==name}?.label ?? environmentLabels[name] ?? (name=="work" ? "日常工作":name)}
    var configurationTitle:String {environmentTitle(env)}
    var currentEnvironment:IndependentEnvironment? {environmentCatalog.first{$0.environment==env}}
    var currentEnvironmentArchived:Bool {currentEnvironment?.archived == true}
    var selectableEnvironments:[IndependentEnvironment] {
        let known=Set(environmentCatalog.map(\.environment))
        let fallback=Array(Set(environments+[env])).filter{!known.contains($0)}.compactMap{IndependentEnvironment(["environment":$0,"label":environmentTitle($0),"configured":$0==env ? configured:true])}
        return (environmentCatalog.filter{!$0.archived}+fallback).sorted{$0.label.localizedStandardCompare($1.label) == .orderedAscending}
    }
    static func validEnvironmentLabel(_ label:String)->Bool {
        let text=label.precomposedStringWithCanonicalMapping.trimmingCharacters(in:.whitespacesAndNewlines)
        return !text.isEmpty && text.unicodeScalars.count<=48 && !text.unicodeScalars.contains {
            [.control,.format,.surrogate].contains($0.properties.generalCategory)
        }
    }
    var launchAvailable: Bool { configurationCanLaunch && projectAvailable && (!isContainerBackend || vscodeReady) && FileManager.default.isExecutableFile(atPath:code) }
    var softwareRequirementsMet:Bool {softwareReady && (usesPrivateConnection || proxyClientConfirmed)}
    var requiredSoftware:[SoftwareItem] {software.filter{(!usesPrivateConnection || $0.id != "clash") && (!isContainerBackend || !["code","plugin"].contains($0.id))}}
    var softwareReady: Bool { isContainerBackend ? FileManager.default.isExecutableFile(atPath:firefox) : (FileManager.default.isExecutableFile(atPath:code) && FileManager.default.isExecutableFile(atPath:binary) && FileManager.default.isExecutableFile(atPath:firefox) && FileManager.default.fileExists(atPath:extensionPath)) }
    var nodeReady: Bool { if usesPrivateConnection {return privateNodeReady};return !node.isEmpty && !selectedNodeMissing && country.range(of:"^[A-Za-z]{2}$",options:.regularExpression) != nil && proxyClientConfirmed && (!socket.isEmpty || !controllerURL.isEmpty) }
    var deploymentInputs: String { profileInputs + [script,policy,extensionPath,firefox,usesPrivateConnection ? privateConnectionInputs:"shared"].joined(separator:"\u{0}") }
    func bootstrap() {
        guard !bootstrapped else {return};bootstrapped=true;automaticStartup=true
        run(["desktop","discover"])
    }
    func selectConfiguration(_ name:String, fresh:Bool = false, saveCurrent:Bool = true) {
        guard !busy else {return};if saveCurrent {save()};browserWebOpening=false;browserWebAfterReady=nil;selectingProfile=true
        for key in Array(readingData) {cancelDataRead(key)}
        dataReadDates=[:];dataReadMessages=[:];storagePreview=nil;storageSheet=false
        clearPreparationCheck();strictStatus=nil;strictCheckedAt=nil;strictBuildProgress="";strictBuildFraction=nil;claudeBackend=environmentCatalog.first{$0.environment==name}?.claudeBackend ?? "unknown";backendMigrationSheet=false;orcaSetupSheet=false;orcaStatus=nil;orcaCheckedAt=nil;orcaApplyNotice="";orcaApplyError="";orcaApplyChanges=[];backendMigrationPlan=nil;backendMigrationError="";backendMigrationFollowUps=[]
        clearBrowserProtectionRecheck()
        let cached=(defaults.dictionary(forKey:"cac.forms.v2") as? [String:[String:String]])?[name] ?? [:]
        clearAccountInspection();regionLanguagePlan="";regionLanguageEdited=false;protectionRepairID="";protectionRepairChanges=[];pluginUpdatePending=false;pluginInstallProgress="";pluginInstallFraction=nil;revealSetupAdvanced=false
        browserTransportMode="compatible";browserTransportChoice="compatible";browserTransportPlan="";browserTransportPreview="";browserFingerprintMode="";browserFingerprintChoice="natural";browserFingerprintPlan="";browserFingerprintPreview="";cliNetworkSandboxMode="standard";gitGuardSummary="";gitGuardFindings=[];configurationBaseline=[:];changeFlowPhase="";profilePlanInputs="";pendingReadyCheck=false;preparationFirefox="";preparationSoftware=[:];changeFlowResumePhase=""
        setupEvidence=nil;journeyEstablished=false;journeyInspection=nil;sharedSetupRequested=false;setupRun=nil;setupRunRecord=nil
        resetTransitHealth();requestedRouteSlot=nil;transitAutoFollow=false;devAcceleration=nil;devAccelDraftCategories=[];devAccelDraftVia="host";devAccelDraftDirty=false;transitRefreshPlanning=false;transitRefreshAutomatic=false;transitRefreshPlanID="";transitRefreshPlanChanged=false;devAccelPendingCategories=[];devAccelPendingVia="host";setupRunSaveKind = .privateConnection
        workflowRepairPlan=nil
        resetConnectionSelection()
        env=name;profileIsDraft=fresh;proxyClient="verge";proxyClientConfirmed=false;controllerURL="";node="";nodeProvider="";savedNodeProvider="";country="";socket="";secret="";upstream="";port="";binary="";firefox="";extensionPath="";script="";policy="";project=cached["project"] ?? "";code=cached["code"] ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
        programVersions=nil;programVersionPlan=nil;programPreparationAfterSave=false;programVersionReadAttempted=false;invalidateStatus();savedDNSMode="";networkCheckMessages=[:];configured=false;hasChecked=false;workflow=nil;history=[];deployment="";nodes=[];nodeChoices=[];nodeChoicesLoaded=false;fileChanges=[];deploymentPlanID="";removalPlan="";interruptedDeployments=[];recoveryID="";recoveryReady=false;profilePlanID="";profileChanges="";scriptConfirmed=false;loginURL="";browserCheck=nil;browserCheckOutput="";resultSummary="";dataReport=nil;dataPreview=nil;dataSheet=false;transferSheet="";dataBackup="";dataChoice="cache";dataAudit=nil;transferPassword=""
        reloadProjects()
        run(["desktop",fresh ? "draft":"profile",name])
    }
    func consumeProfile(_ values:[String:String]) {
        if let label=values["label"],!label.isEmpty {environmentLabels[env]=label;defaults.set(environmentLabels,forKey:"cac.environment.labels")}
        if let cb=values["claudeBackend"],!cb.isEmpty {claudeBackend=cb}
        dedicatedEngine=values["backend"]=="private"
        let cached=(defaults.dictionary(forKey:"cac.forms.v2") as? [String:[String:String]])?[env] ?? [:]
        let sameClient=(cached["proxyClient"] ?? "verge") == (values["proxyClient"] ?? "verge")
        for (name,key) in fields {if let value=values[name] {let canUseDraft=name=="extension" || ((dedicatedEngine || values["backend"]==nil) && ["binary","firefox"].contains(name)) || (sameClient && ["script","policy"].contains(name));self[keyPath:key]=value.isEmpty && canUseDraft ? cached[name] ?? "":value}}
        nodeProvider=values["nodeProvider"] ?? ""
        if dedicatedEngine {script="";policy=""}
        if values["proxyClient"] == nil {proxyClient="verge";controllerURL=values["controllerURL"] ?? ""}
        savedProxyClient=proxyClient;proxyClientConfirmed = !profileIsDraft || proxyClientConfirmed || proxyClients.filter(\.installed).count<2
        profileIsDraft=false
        configurationBaseline=currentChangeValues
        if dedicatedEngine {configurationBaseline["binary"]=values["binary"] ?? ""}
        restoreConnectionSelection(values)
        restorePluginDraft()
        restoreChangeFlow()
        clashSetupPlan=nil;clashSetupContext=""
        associatedScript=selectedProxyClient?.associatedScript ?? "";scripts=selectedProxyClient?.scripts ?? []
        selectingProfile=false;scriptConfirmed=false;reloadProjects();save()
    }
    func openWorkspace() {
        guard !busy else {return}
        guard launchAvailable else {if !configurationCanLaunch {openSetupJourney()}else{page="工作台"};progress=launchBlockReason;return}
        let value=["env":env,"code":code,"project":project]
        guard let data=try? JSONSerialization.data(withJSONObject:value),let json=String(data:data,encoding:.utf8) else{return}
        run(["desktop","open-workspace",json])
    }
    func deploymentChanged() {deploymentPlanID="";fileChanges=[];deploymentReviewed=false;deploymentScriptPreview=nil}
    func rememberResult(_ args:[String]) {
        // Follow-up status reads must not erase the action's useful next step.
        if DesktopText.hasNextStep(args) {resultSummary=DesktopText.success(args,dedicated:dedicatedEngine)}
    }
    func readPlan(_ json:String) {
        guard let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else{return}
        deploymentPlanID=value["id"] as? String ?? ""
        deploymentScriptPreview=ScriptPreviewReference(value["scriptPreview"] as? [String:String])
        fileChanges=(value["changes"] as? [[String:Any]] ?? []).compactMap{v in guard let p=v["path"] as? String else{return nil};return FileChange(path:p,kind:v["kind"] as? String ?? "file",action:v["action"] as? String ?? "update")}
    }
    func consumeDiscovery(_ r:[String:Any]) {
        discoveryComplete=true
        proxyClients=(r["proxyClients"] as? [[String:Any]] ?? []).compactMap(ProxyClientItem.init)
        if proxyClients.isEmpty {var legacy=r["clashVerge"] as? [String:Any] ?? [:];legacy["id"]="verge";legacy["title"]="Clash Verge";if let item=ProxyClientItem(legacy){proxyClients=[item]}}
        let installed=proxyClients.filter(\.installed)
        if !proxyClientConfirmed && installed.count==1 {proxyClient=installed[0].id;proxyClientConfirmed=true}
        let clash=proxyClients.first{$0.id==proxyClient}
        if proxyClientConfirmed && !usesPrivateConnection {fillProxyDiscovery(clash)}
        let extensions=r["extensions"] as? [[String:Any]] ?? []
        detectedUnsupportedVersions=extensions.filter{$0["supported"] as? Bool != true}.compactMap{$0["version"] as? String}
        let selected=extensions.last(where:{$0["supported"] as? Bool == true})
        managedExtension=ManagedExtension(r["managedExtension"] as? [String:Any] ?? [:])
        containerPanelExtension=ManagedExtension(r["containerPanelExtension"] as? [String:Any] ?? [:])
        if !configured && extensionPath.isEmpty && binary.isEmpty {
            if let managedExtension,managedExtension.ready {extensionPath=managedExtension.extensionPath;binary=managedExtension.binary}
            else {extensionPath=selected?["path"] as? String ?? "";binary=selected?["binary"] as? String ?? ""}
        }
        if let found=r["firefox"] as? String,!found.isEmpty,!FileManager.default.isExecutableFile(atPath:firefox) {firefox=found}
        if let found=r["code"] as? String,!found.isEmpty,!FileManager.default.isExecutableFile(atPath:code) {code=found}
        environments=r["environments"] as? [String] ?? []
        if let rows=r["environmentCatalog"] as? [[String:Any]] {consumeEnvironmentCatalog(rows)}
        if !proxyClientConfirmed {scripts=[];associatedScript=""}
        if proxyClientConfirmed && !usesPrivateConnection {associatedScript=clash?.associatedScript ?? "";scripts=clash?.scripts ?? [];if script.isEmpty && !associatedScript.isEmpty {script=associatedScript}}
        software=[
            SoftwareItem(id:"clash",title:proxyClientTitle,detail:!proxyClientConfirmed ? "检测到多个客户端，请在下面选择本次使用的客户端。":clash?.installed == true ? "已找到。请在这个客户端开启 TUN，避免同时运行两个 TUN。":"没有找到，请先安装并打开所选客户端。",ready:proxyClientConfirmed && clash?.installed == true),
            SoftwareItem(id:"code",title:"Visual Studio Code",detail:FileManager.default.isExecutableFile(atPath:code) ? "已找到本机 VSCode。":"没有找到；安装后再检查，或展开下方选择路径。",ready:FileManager.default.isExecutableFile(atPath:code)),
            SoftwareItem(id:"plugin",title:"Claude Code 插件",detail:managedExtension?.ready==true ? "\(managedExtension?.version ?? "") 安装文件已准备。保护会在后面的准备步骤中单独检查。":selected == nil ? "无需先在 VSCode 安装插件。点击下方按钮，准备已适配的专用版本。":"本机找到已适配版本 \(selected?["version"] as? String ?? "")；也可以使用推荐的专用版本。",ready:managedExtension?.ready==true || selected != nil),
            SoftwareItem(id:"firefox",title:"Firefox",detail:FileManager.default.isExecutableFile(atPath:firefox) ? "已安装。CC Care 会使用独立的浏览器资料。":"还没安装。它用于 Claude 登录，不用改默认浏览器。",ready:FileManager.default.isExecutableFile(atPath:firefox))
        ]
        save()
    }
    func consumeDashboard(_ values:[String:Any]) {
        dedicatedEngine=values["backend"] as? String=="private"
        if let cb=values["claudeBackend"] as? String,!cb.isEmpty {claudeBackend=cb}
        if claudeBackend=="container",strictStatus==nil,!strictChecking {refreshStrictStatusInBackground(force:true)}
        pureContainer=values["pureContainer"] as? Bool ?? false
        vscodeOptional=values["vscodeOptional"] as? Bool ?? false
        containerImagePrepared=values["containerImagePrepared"] as? Bool ?? false
        if let account=values["account"] as? [String:Any],account["environment"] as? String==env {accountStatus=EnvironmentAccountStatus(account)}
        if let engine=values["engine"] as? [String:Any] {privateEngineProcessState=engine["state"] as? String ?? "";proxyCertificateWarnings=engine["certificateWarnings"] as? [String] ?? [];consumeNodeCertificates(engine)}
        hasChecked=true;configured=values["configured"] as? Bool ?? false
        savedDNSMode=values["dnsMode"] as? String ?? ""
        nonessentialAllowed=values["nonessentialTraffic"] as? String=="allowed"
        privacyReady=values["privacyReady"] as? Bool ?? false;vscodeReady=values["vscodeReady"] as? Bool ?? false;browserReady=values["browserReady"] as? Bool ?? false
        guardState=values["guard"] as? String ?? "unavailable";guardExpires=values["expiresAt"] as? Double ?? 0
        guardReason=values["reason"] as? String ?? "";guardCheckedAt=parseStatusDate(values["checkedAt"])
        assign(\.firefoxUpdates,FirefoxUpdates(values["firefoxUpdates"]))
        browserTransportMode=values["browserTransport"] as? String ?? "compatible";if browserTransportPlan.isEmpty {browserTransportChoice=browserTransportMode}
        browserFingerprintMode=values["browserFingerprint"] as? String ?? "";if browserFingerprintPlan.isEmpty {browserFingerprintChoice=browserFingerprintMode.isEmpty ? "natural" : browserFingerprintMode}
        cliNetworkSandboxMode=values["cliNetworkSandbox"] as? String ?? "standard"
        privacyState=values["privacy"] as? String ?? "尚未检查";vscodeState=values["vscode"] as? String ?? "尚未检查";browserState=values["browser"] as? String ?? "尚未检查"
        savedNode=values["node"] as? String ?? "";savedNodeProvider=values["nodeProvider"] as? String ?? "";savedCountry=values["country"] as? String ?? "";checkedAt=Date().formatted(date:.omitted,time:.standard)
        consumeBackground(values);consumePrivateNetworkObservation(values["networkObservation"])
        savedProxyClient=values["proxyClient"] as? String ?? savedProxyClient
        consumeRegion(values["region"] ?? values["regionReport"]);consumeProtection(values["protectionReport"]);consumeSpeedDashboard(values)
        if let raw=values["setupEvidence"],JSONSerialization.isValidJSONObject(raw),let bytes=try? JSONSerialization.data(withJSONObject:raw) {setupEvidence=try? JSONDecoder().decode(SetupEvidence.self,from:bytes)}
        if !configured {setupEvidence=nil}
        reconcileJourney()
        if pendingReadyCheck {
            pendingReadyCheck=false
            if backgroundRouteFresh(Date()) && !hasConfigurationDraft && programsPrepared && setupEvidence?.interrupted != true && setupEvidence?.deploymentCurrent != false && !hasUnfinishedPreparation && (!dedicatedEngine || setupEvidence?.deploymentPending==false) {journeyEstablished=true;journeyInspection=nil;setChangeFlow("complete")}
            // Reconciliation may have found a missing launcher or an unfinished
            // preparation. A healthy running Guard does not repair those files.
            else if !["prepare","deploy"].contains(changeFlowPhase) {setChangeFlow("check")}
        }
    }
    func consumePrivateNetworkObservation(_ value:Any?) {
        let observation=value as? [String:Any]
        assign(\.privateNetworkKind,observation?["kind"] as? String ?? "");assign(\.privateNetworkReason,observation?["reason"] as? String ?? "")
    }
    func consumeRegion(_ value:Any?) {
        guard let value,JSONSerialization.isValidJSONObject(value),let data=try? JSONSerialization.data(withJSONObject:value) else {assign(\.regionReport,nil);return}
        assign(\.regionReport,try? JSONDecoder().decode(RegionReport.self,from:data));if !regionLanguageEdited {assign(\.regionLanguageChoice,regionReport?.languagePolicy ?? "en-US")}
    }
    func cancel() { setupRun=nil;setupRunSaveKind = .privateConnection;setupResumeSaveAfterPreview=false;environmentSwitchStopQueue=[];environmentSwitchBatchActive=false;transitRefreshPlanning=false;transitRefreshAutomatic=false;transitRefreshPlanID="";transitRefreshPlanChanged=false;clearPreparationCheck();clearEnvironmentSelectionIntent();privatePreparePlanID="";privateContinueAfterSave=false;queue=[];workflowAuto=false;cancelRequested=true;runtimePreparation?.cancel(); if cancellable {progress="正在停止；已完成的配置不会自动撤销";if active?.isRunning == true {active?.terminate()}} else {progress="将在本步结束后停止；配置写入不会中途强杀"} }
    var profileInputs:String {[env,usesPrivateConnection ? "private":proxyClient,node,nodeProvider,country,socket,controllerURL,secret,upstream,port,binary].joined(separator:"\u{0}")}
    func guardLabel(_ date:Date)->String {protectionSummary(date).title}
    var networkSummary:String {
        guard let data=networkPlan.data(using:.utf8),let p=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let before=p["before"] as? [String:Any],let after=p["after"] as? [String:Any] else {return ""}
        func ipv6(_ v:Any?)->String {switch v as? String {case "off":return "关闭";case "automatic":return "自动";case "link-local only":return "仅本地链路";default:return "未知"}}
        func dns(_ v:Any?)->String {let a=v as? [String] ?? [];return a.isEmpty ? "自动":a.joined(separator:", ")}
        return "服务：\(p["service"] as? String ?? "")\nIPv6：\(ipv6(before["ipv6"])) → \(ipv6(after["ipv6"]))\nDNS：\(dns(before["dns"])) → \(dns(after["dns"]))"
    }
    func previewSystem() {
        var input:[String:Any]=["service":networkService,"ipv6":"off"]
        if changeDNS {input["dns"]=dnsServers.split(whereSeparator:{$0.isWhitespace || $0==","}).map(String.init)}
        guard let data=try? JSONSerialization.data(withJSONObject:input),let json=String(data:data,encoding:.utf8) else {return}
        networkPlan="";run(["desktop","system-plan",json])
    }
    func invalidateStatus() {proxyCertificateWarnings=[];nodeCertificateFailure=nil;nodeCertificateTrust=nil;nodeDiagnosisCode=nil;nodeDiagnosisTitle=nil;nodeDiagnosisSuggestion=nil;nodeDiagnosisHop=nil;activeTransit=nil;transitRecoveryPhase=nil;transitPoolStrategyLive=nil;transitPoolTotal=0;tlsDiagnosis=nil;checkCertificateStage=nil;exitProbeFallbackHost=nil;statusRevision += 1;protectionReport=nil;exitProfile=nil;serviceChecks=[];protectionObservation=nil;exitHistoryReport=nil;exitIpLock=nil;foregroundRefreshPending=false;recoveryPhase="";recoveryReasonCode="";nextRecheckAt=nil;recoveryWaitReason=nil;recoveryEvents=[];privateNetworkKind="";privateNetworkReason="";guardReason="";guardCheckedAt=nil;backgroundRunning=nil;backgroundPID=nil;observedGuardPID=nil;backgroundLoaded=nil;backgroundObservedAt=nil;browserCheck=nil;browserCheckOutput="";regionReport=nil;privacyReady=false;vscodeReady=false;browserReady=false;pureContainer=false;vscodeOptional=false;containerImagePrepared=false;hasChecked=false;guardState="尚未检查";privacyState="尚未检查";vscodeState="尚未检查";browserState="尚未检查";guardExpires=0;checkedAt=""}
    func previewProfile() {
        let input=Dictionary(uniqueKeysWithValues:fields.map{($0.key,self[keyPath:$0.value])}).merging(["backend":dedicatedEngine ? "private":"shared"]){_,new in new}
        guard let data=try? JSONSerialization.data(withJSONObject:input),let json=String(data:data,encoding:.utf8) else {return}
        profilePlanID="";run(["desktop","profile-update-plan",json])
    }
    /// Returns whether preparation was actually started.
    @discardableResult func setup()->Bool {
        if usesPrivateConnection && !dedicatedEngine {progress="先预览并保存内置代理的节点设置，再准备专用程序。";openSetupJourney();showJourneyStep(2);return false}
        // Container mode never needs the Mac Claude program; the reviewed plugin, when downloaded, prepares the VSCode panel.
        let pureMode=isContainerBackend
        let missing=[("配置编号",env),("代理节点",node),("出口国家",country),("Clash 控制接口",dedicatedEngine ? "private":(socket.isEmpty ? controllerURL:socket)),("Claude 程序",pureMode ? "container":binary),("Claude 插件",pureMode ? "container":extensionPath),("Clash 已关联脚本",dedicatedEngine ? "private":script),("Firefox",firefox)].filter{$0.1.isEmpty}.map{$0.0}
        guard usesPrivateConnection || proxyClientConfirmed else {progress="外部 Clash 兼容模式需要先选择客户端。";openSetupJourney();showJourneyStep(0);return false}
        guard !pluginUpdatePending && !hasConfigurationDraft else {progress="请先预览并保存修改，再重新准备保护。";openChangeFlow();return false}
        guard missing.isEmpty else {output="请先补齐："+missing.joined(separator:"、");progress=output;failed=true;lastArgs=[];return false}
        guard clashSetupReady else {output="请先检查接入配置，并应用或使用检测结果。无需自己编写脚本。";progress=output;failed=true;lastArgs=[];return false}
        let fm=FileManager.default
        let programsExist=pureMode ? fm.isExecutableFile(atPath:firefox) : (fm.isExecutableFile(atPath:binary) && fm.isExecutableFile(atPath:firefox) && fm.fileExists(atPath:extensionPath))
        guard programsExist,(dedicatedEngine || fm.fileExists(atPath:script)) else {output=pureMode ? "请确认 Firefox 和已关联的代理脚本都真实存在。先安装 Firefox，再重试。":"请确认 Claude、Firefox、插件目录和已关联的代理脚本都真实存在。先安装缺少的软件，再重试。";progress="尚未开始：缺少所需软件或脚本";failed=true;lastArgs=[];return false}
        var input=Dictionary(uniqueKeysWithValues:fields.map{($0.key,self[keyPath:$0.value])}).merging(["backend":dedicatedEngine ? "private":"shared"]){_,new in new}
        if pureMode {input["binary"]="";input["extension"]=containerPanelSource}
        guard let data=try? JSONSerialization.data(withJSONObject:input),let json=String(data:data,encoding:.utf8) else {return false}
        journeyInspection=nil;setChangeFlow("prepare")
        workflowAuto=true;run(["desktop","workflow-start",json]);return true
    }

    func export() {
        let panel=NSSavePanel();panel.nameFieldStringValue="CC Care-diagnostic.txt"
        if panel.runModal() == .OK, let url=panel.url { do {try clean(output).write(to:url,atomically:true,encoding:.utf8)} catch {output="保存失败："+error.localizedDescription} }
    }
    func hint(_ text:String)->String {
        let value=text.lowercased()
        // Setup, update, transit refresh and download acceleration never wait for Claude in a terminal or
        // Cindy; name what actually blocks instead of asking the user to close those (0.36.16/0.36.19).
        if text.contains("并退出 CC Care 打开的专用 VSCode 和 Firefox") {
            let still=text.range(of:"（仍在运行：").map{String(text[$0.upperBound...].prefix{$0 != "）"})} ?? ""
            return "还有会阻止这次更新的程序在运行"+(still.isEmpty ? "":"："+still)+"。请退出这个环境打开的 VSCode 和 Firefox，稍等几秒再重试。终端和 Cindy 里的 Claude 不用退出。"
        }
        if text.contains("请先停止后台保护") || text.contains("请先退出这个环境的专用窗口") {return DesktopText.closeWindowsFirst+"“停止保护…”按钮就在本页。"}
        if text.contains("Firefox 程序发生变化") {return "Firefox 程序发生变化，保护已暂停。请点击“恢复保护”，保存浏览器内容后确认；会退出专用 Firefox 并重启检查，CLI、账号和节点保留。"}
        if value.contains("cc_browser_session_upgrade") {return "这个专用 Firefox 由旧版启动。退出它再打开一次即可，登录资料会保留；不用停止保护或退出 VSCode。"}
        if value.contains("cc_browser_session_changed") {return "当前专用 Firefox 的身份或设置未通过检查。请只退出这个专用浏览器再重新打开；不用停止保护或退出 VSCode。"}
        if text.contains("无法准备此环境的专用 Firefox") {return "无法准备专用 Firefox。请检查 Firefox 的安装位置、环境资料的访问权限和剩余磁盘空间。"}
        if text.contains("专用 Firefox 未能完成启动") {return "专用 Firefox 未能完成启动。请检查 Firefox 是否装在“应用程序”中，以及环境资料是否可访问。"}
        if text.contains("还没有完成窗口初始化") {return "专用 Firefox 没有完成窗口初始化。请检查是否有 Firefox 弹窗，关闭后再重试。"}
        if value.contains("close the dedicated login browser") {return "专用 Firefox 已打开。这项操作需要它先退出，登录资料会保留；不用停止保护或退出 VSCode。"}
        if value.contains("dedicated browser handoff") || value.contains("browser check timed out") {return "没有确认页面已交给当前环境的专用 Firefox，因此没有继续打开目标页面。请检查专用窗口后重试；不会改用默认浏览器。"}
        if text.contains("检测到休眠或后台检查中断") {return "Mac 休眠或保护的检查曾中断，正在重新检查程序和出口节点。通过后自动恢复，不需要重新配置节点。"}
        for reason in ["Claude 程序或设备信息保护校验未通过，请退出专用窗口后重新准备。","专用插件或启动器校验未通过，请退出专用 VSCode 后查看修复方案。","Firefox 程序发生变化，请退出专用浏览器后重新准备。","专用 Firefox 的身份、地区或关键设置核对未通过，请先退出专用浏览器后重新检查。","环境设置发生变化，请停止保护后重新准备。","本地账号核对未通过，请到“Claude 与浏览器”核对账号；无需清空环境。"] {if text.contains(reason) {return reason}}
        if text.contains("受管保护核对未通过") || text.contains("受管设置、程序或账号核对未通过") {return "保护检查未通过。请展开“最近一次检查的原因”查看具体项目；这不等于节点坏了，不要因此重配 Clash。"}
        if usesPrivateConnection && value.contains("cc_engine_") {
            if value.contains("interface") {return "内置代理的物理网络接口不可用。到“连接与保护 → 内置专用代理”查看来源更新，选择可用的 Wi-Fi／以太网／PPPoE 拨号接口，再预览保存。"}
            return "内置代理的来源或节点需要检查。到“连接与保护 → 内置专用代理”查看来源更新并预览原节点；不会自动换节点，也不用重载 Clash。"
        }
        if value.contains("cc_account_") || text.contains("账号与此环境") || text.contains("请先确认当前账号") {return "账号检查没有通过。请到“Claude 与账号 → 账号与登录”检查本地登录资料，再确认此环境应该使用哪个账号。不会自动退出或替换账号。"}
        if text.contains("的 HTTPS 证书校验未通过") {return "连接检查的 HTTPS 证书校验未通过，保护保持暂停。具体网站和证书原因见下方检查详情；请检查 Mac 日期及网络证书，不需要删除环境或重新导入订阅。"}
        if value.contains("unable to get local issuer certificate") {return "连接检查网站的 HTTPS 证书校验失败，暂时没有放行连接；这不等于 VPS 被封。请先检查 Mac 日期，并更新 CC Care 的证书兼容修复，不需要删除环境或重新导入订阅。"}
        if value.contains("guard has no fresh validated route") {return "专用连接暂时没有有效的检查记录。请到“连接与保护”查看原因，再重试打开。"}
        if value.contains("protected vscode") || value.contains("cac vscode wrapper drift") {return "后台启动器与专用插件的校验记录不一致，已停止启动。请点击“重新准备并启动…”（或在设置向导重新准备专用程序），完成准备后再写入后台设置并启动保护；节点和账号会保留，不需要重载 Clash。"}
        if value.contains("cannot verify whether the guard service is stopped") {return "暂时无法确认保护是否已停止，已暂停操作。请到“设置与帮助 → 排查问题”查看后台启动诊断，确认状态后再继续；不要按已停止处理。"}
        if value.contains("stop the guard service") || text.contains("请先停止原后台保护") {return "保护仍在运行，暂时不能改写启动设置。请在本页点击“停止保护…”，确认停止后再写入改动；已准备的配置会保留。"}
        if text.contains("CC Care 覆写被改成") {return "CC Care 覆写的“全局启用”被打开了。只关闭这份 CC Care 覆写的全局开关，保留订阅关联，再检查一次。不要改动你原来的 ISP 覆写。"}
        if value.contains("implementation changed") {return "CC Care 已更新，旧的程序准备流程不能直接继续。请结束这次流程，再重新检查软件并设置；已经完成的改动会保留。"}
        if value.contains("setup inputs changed since start") {return "准备期间软件或配置文件发生了变化。请结束旧流程，再重新检查软件并设置。"}
        if let data=text.data(using:.utf8),let result=(try? JSONSerialization.jsonObject(with:data)) as? [String:String],let error=result["error"],error.contains("接入") || error.contains("所选 Clash") || error.contains("Clash Verge") || error.contains("Clash Party") {return error}
        if let line=text.components(separatedBy:.newlines).first(where:{$0.contains("Error: ") && ($0.contains("控制接口") || $0.contains("读取 Clash 节点") || $0.contains("所选 Clash"))}) {return line.components(separatedBy:"Error: ").dropFirst().joined(separator:"Error: ")}
        if value.contains("provider") && value.contains("fallback") {return usesPrivateConnection ? "内置代理的出口分组未通过检查。请重新预览，再准备专用程序并写入后台设置；来源失效时保持暂停。":"专用出口分组带有不安全的备用出口，已停止。请重新准备专用程序并重载 Clash；来源失效时只能拒绝连接，不能改为直连或其他节点。"}
        if value.contains("provider") && (value.contains("conflict") || value.contains("duplicate")) {return usesPrivateConnection ? "来源中发现同名节点，无法确认真正的出口。请先在原订阅或节点文件调整重名项，再重新读取并选择。":"发现同名节点或来源，无法确认真正的出口。请先在 Clash / Sub-Store 调整重名项，再重新读取并选择；不会按名字猜测。"}
        if value.contains("legacy") && value.contains("guard") {return "发现旧版保护（旧 Guard）配置，需要先检查迁移。在“添加另一份节点订阅 / 检查旧 Guard”查看旧入口和 DNS 引用，先备份，再按提示处理。"}
        if value.contains("provider") && (value.contains("node") || value.contains("missing") || value.contains("ambiguous") || value.contains("group") || value.contains("source")) {return usesPrivateConnection ? "内置代理的节点来源或出口分组未通过检查。请查看原来源更新，明确载入节点列表后再预览；不用重载 Clash。":"专用节点来源或分组未通过检查。请在 Clash 更新并重载覆写，再重新读取节点，确认来源和具体节点；不会改走其他节点。"}
        if value.contains("did not expose the actual connection") {
            if connectionBaseline.transit != nil {return "两跳连接没有取得可检查的连接记录，保护保持暂停。这可能是中转握手或最终节点连接失败，并不等于节点已连通。可以先重新检查，连续失败时点“更换节点”选择其他中转或最终出口；不要反复重建环境。"}
            return "暂时无法确认这条连接实际经过的节点，保护保持暂停。可以先重新检查，连续失败时点“更换节点”选择其他出口；不会自动换节点或走直连。"
        }
        if value.contains("extension") && (value.contains("download") || value.contains("integrity") || value.contains("hash") || value.contains("archive")) {return "专用插件文件没有准备成功。请检查网络后重试；现有 VSCode 和已保存配置未被替换。"}
        if text.contains("当前 Firefox 未能一致输出") || text.contains("地区语言缺少当前 Firefox") {return "这台 Firefox 的语言和日期格式尚未一起通过验证。原设置没有改变；先保持英文，或准备支持目标语言的 Firefox 后重新预览。"}
        // Name the actual region failure; the generic sentence below hid which of these happened (0.36.33).
        if let range=text.range(of:"出口地区诊断：") {
            let detail=text[range.upperBound...].prefix{!$0.isNewline && $0 != "\""}
            if !detail.isEmpty {return String(detail)}
        }
        if value.contains("close active region sessions") {return "这个环境还有用之前的出口或时区启动的 Claude（终端、Cindy 或 VSCode）。先退出它们，再重新打开。"}
        if value.contains("region provider") && value.contains("disagree") {return "查询出口时区的服务给出的国家或时区和已验证的出口不一致，已拒绝启动（地理库对这个 IP 的归属不一致）。可以稍后重试或换一个出口节点；不会猜测时区。"}
        if value.contains("region provider") && (value.contains("unavailable") || value.contains("rejected") || value.contains("timeout") || value.contains("invalid")) || value.contains("region providers unavailable") {return "查询出口时区的服务暂时不可用或被限流（很多人共用的机场节点常见），没拿到两个一致的结果，已停止启动。稍后重试；保护本身不受影响。"}
        if value.contains("region") && (value.contains("unavailable") || value.contains("timezone") || value.contains("expired") || value.contains("country") || value.contains("binding")) {return "未取得与当前出口一致的时区记录，已停止启动。请检查节点和出口地区；不要改成本机时区继续。"}
        if value.contains("region") && value.contains("disabled") {return "这套配置尚未启用出口地区保护。请启用后重新准备专用程序。"}
        if value.contains("could not be loaded by launchd") {return "macOS 未能加载后台保护。请查看后台启动诊断；这还不是连接检查结果。"}
        if value.contains("startup has no status response") {return "后台保护没有返回状态。请先检查后台启动设置和日志，不必先更换节点。"}
        if value.contains("upstream closed before connection observation") {return "所选代理线路在完成连接检查前断开了。请回到“订阅与节点”确认已保存的是你要使用的新节点，再检查中转和最终节点；这条报错不要求关闭 Firefox 或 VSCode。"}
        if value.contains("probe timeout") {return "连接检查未及时完成，连接保持阻断；这不等于已发现真实 IP 泄露。请查看详情。"}
        if value.contains("local data") && value.contains("interrupted") {return "上次资料操作意外中断，请到“本地资料”先检查并恢复。"}
        if value.contains("recovery conflict") || value.contains("refuses to overwrite") {return "资料后来有新改动，已保留现场。请查看详情，不要直接覆盖。"}
        if value.contains("preview expired") || value.contains("changed since preview") {return "资料或设置发生了变化，请重新预览。"}
        if value.contains("unsafe local data") || value.contains("unowned login browser") {return "发现链接、特殊文件或无法确认归属的资料，已停止。请查看详情。"}
        if value.contains("external claude config") {return "当前 Claude 目录在 CC Care 之外，本页暂不处理。请使用由 CC Care 创建的独立配置。"}
        if value.contains("no matching local data") {return "没有找到这类资料，无需清理。"}
        if value.contains("verify running processes") {return "无法确认相关程序已退出，暂不修改资料。请退出专用窗口后重试。"}
        if value.contains("close claude") || value.contains("close the cac vscode") {return "请先退出 Claude、CC Care 打开的 VSCode 和登录用 Firefox，再预览。"}
        if value.contains("guard service is unavailable") {return usesPrivateConnection ? "后台保护没有连接上，请到“检查连接”点“启动保护”。":"后台保护没有连接上，请到设置向导第 4 步点“启动保护”。"}
        if value.contains("enoent") {return "找不到所需文件：请到设置向导检查缺少的软件或文件"}
        if value.contains("existing environment differs") {return "所选程序路径还没有保存。请在本页点击“检查并修复设置”，核对后保存并继续；不需要重新选节点。"}
        if value.contains("differs") {return "检查结果与已保存的设置不一致。请查看详细原因，在当前设置流程中检查后重试。"}
        if value.contains("please stop") || value.contains("must stop") || value.contains("stop the background") || value.contains("stop background protection") || value.contains("please close") || value.contains("must close") || value.contains("close dedicated") || value.contains("close the dedicated") {return DesktopText.closeWindowsFirst}
        if value.contains("since preview") || value.contains("since planning") {return "预览后设置发生了变化，请重新预览。"}
        if value.contains("unfinished setup") {return "上次设置还没结束，请在设置向导中继续或结束上次流程。"}
        if value.contains("unsupported") || value.contains("unreviewed") || value.contains("not been studied") {return "这个版本尚未适配，不能跳过验证"}
        if value.contains("tun") {return "请检查 Clash 的 TUN 开关和当前配置"}
        if value.contains("country") || value.contains("route") || value.contains("node") {return "连接检查未通过：请检查节点、国家和脚本重载"}
        if value.contains("authorization") {return "系统授权未完成；请检查备份记录后重试"}
        return "操作未完成；请查看详情并修正后重试"
    }
    func clean(_ text:String) -> String {
        var value=text.replacingOccurrences(of:NSHomeDirectory(),with:"~")
        for pattern in [#"https?://[^\s"<>]+"#,#"(?i)"?(?:authorization|access_token|refresh_token|password|secret|token|code|state)"?\s*[:=]\s*(?:"[^"\n]*"|[^\s,}]+)"#] {
            value=value.replacingOccurrences(of:pattern,with:"[已隐藏敏感内容]",options:.regularExpression)
        }
        return value
    }
    func openExternal(_ path:String) { NSWorkspace.shared.open(URL(fileURLWithPath:path)) }
    func openHelp() {guard let resource=Bundle.main.resourceURL else{return};let guide=resource.appendingPathComponent("Help/界面使用.md");NSWorkspace.shared.open(FileManager.default.fileExists(atPath:guide.path) ? guide:resource.appendingPathComponent("Help/使用说明.md"))}
    func browse(_ address:String) { if let url=URL(string:address) {NSWorkspace.shared.open(url)} }
    func appBinary(_ key:ReferenceWritableKeyPath<Controller,String>) {
        let panel=NSOpenPanel();panel.canChooseDirectories=false;panel.allowedContentTypes=[.applicationBundle]
        if panel.runModal() == .OK, let url=panel.url {self[keyPath:key]=url.appendingPathComponent("Contents/MacOS/firefox").path;save()}
    }
    func openLogin() {
        let value=loginURL;loginURL=""
        guard value.utf8.count<=16384 else {failed=true;progress="链接过长";output="登录链接不能超过 16 KB。";lastArgs=[];return}
        run(["browser","open","--env",env],input:value)
    }
    var canPreviewDeployment:Bool {configured && (dedicatedEngine || !script.isEmpty)}
    func deploymentArgs(_ apply:Bool) -> [String] {
        if apply {return ["desktop","deployment-apply",env,deploymentPlanID]}
        let value=["env":env,"script":script,"policy":policy]
        let data=(try? JSONSerialization.data(withJSONObject:value)) ?? Data()
        return ["desktop","deployment-plan",String(data:data,encoding:.utf8) ?? "{}"]
    }
    func choose(_ key: ReferenceWritableKeyPath<Controller,String>, directory: Bool = false) {
        let panel = NSOpenPanel(); panel.canChooseDirectories = directory; panel.canChooseFiles = !directory
        if panel.runModal() == .OK, let url = panel.url { self[keyPath:key] = url.path;save() }
    }
    /// A confirmation opened while busy could only end in an ignored run.
    static func commandTimeout(_ args:[String])->TimeInterval? {
        switch args.prefix(2).joined(separator:" ") {
        // VZ prepares a new disk in several stages, with backend timeouts for
        // the download, bootstrap and readiness checks.
        case "desktop extension-install","desktop extension-import","desktop program-review-run","desktop vz-prepare":return nil
        case "desktop app-update-download","desktop app-update-stage":return 900
        case "desktop environment-delete-plan","desktop environment-delete-apply","desktop strict-cleanup","desktop strict-stop":return 300
        case "desktop strict-prepare":return 3630
        default:return 120
        }
    }
    func request(_ args: [String]) { guard !busy else {return}; pending = args }
    func requestProtectionStop() {
        guard configured,!busy else{return}
        request(["guard","stop","--env",env])
    }
    func clearPreparationCheck() {
        preparationCheck=nil;preparationRetry=nil;preparationApproved=nil;preparationIssue=""
    }
    // Read existing session records before preparation starts or resumes. This
    // is UI guidance only: backend write admission still repeats its checks.
    func beginPreparationCheck(_ args:[String],input:String?)->Bool {
        guard args.first=="desktop",["workflow-start","workflow-resume","workflow-repair-apply"].contains(args.dropFirst().first ?? "") else{return false}
        if preparationApproved==args {preparationApproved=nil;if args[1]=="workflow-start" {workflowAuto=true};return false}
        guard configured else{return false}
        preparationCheck=(env,args,input);preparationRetry=preparationCheck
        cancelRequested=false;queue=[]
        run(["desktop","environments"]);return true
    }
    @discardableResult func consumePreparationCheck(_ args:[String],_ text:String,succeeded:Bool)->Bool {
        guard args==["desktop","environments"],let check=preparationCheck else{return false}
        preparationCheck=nil
        guard check.environment==env,!operationCancelled else {preparationRetry=nil;workflowAuto=false;queue=[];return true}
        func refuse(_ message:String) {workflowAuto=false;queue=[];failed=true;setupRun=nil;preparationIssue=message;progress=message;journeyInspection=2;preparationNoticeRevision += 1}
        guard succeeded,let data=text.data(using:.utf8),let rows=(try? JSONSerialization.jsonObject(with:data)) as? [[String:Any]],let row=rows.first(where:{$0["environment"] as? String==env}),let loaded=row["serviceLoaded"] as? Bool,let isBusy=row["busy"] as? Bool,let sessions=row["sessions"] as? [[String:Any]] else {
            refuse("还没有确认保护已停止、专用窗口已退出。请在这里停止保护、退出专用窗口，再点“重新检查并继续”。没有开始准备。");return true
        }
        consumeEnvironmentCatalog(rows);backgroundLoaded=loaded
        // Claude CLI sessions (a terminal, or a host such as Cindy) do not block preparation: the backend
        // never required them stopped, and with Guard stopped their requests fail rather than leave another way.
        // They also hold region leases (claude, claude-child, privacy-process) when exit-IP protection and
        // verified privacy are active. VSCode and Firefox profiles are rewritten, so they still have to be closed.
        let windows=sessions.filter{!["guard-service","private-engine","cli","cli-child","claude","claude-child","privacy-process"].contains($0["kind"] as? String ?? "")}
        if loaded || !windows.isEmpty || (isBusy && sessions.isEmpty) {
            var todo:[String]=[]
            if loaded {todo.append("后台保护还没有停止，请点这里的“停止保护…”。")}
            if !windows.isEmpty {todo.append("请保存工作，退出这个环境打开的 VSCode 和 Firefox。"+Array(Set(windows.compactMap{$0["reason"] as? String})).sorted().joined(separator:"；"))}
            if todo.isEmpty {todo.append("专用窗口的运行状态尚未确认，请退出后重新检查。")}
            refuse(todo.joined(separator:"\n")+"\n已完成的准备会保留，没有继续写入。");return true
        }
        preparationIssue="";preparationRetry=nil;preparationApproved=check.args
        run(check.args,input:check.input);return true
    }
    func beginRunStopCheck(_ args:[String])->Bool {
        guard setupRun == .stop,args==["guard","stop","--env",env] else{return false}
        if runStopApproved==env {runStopApproved=nil;return false}
        guard configured else{return false}
        runStopCheck=env;cancelRequested=false;queue=[]
        run(["desktop","environments"]);return true
    }
    @discardableResult func consumeRunStopCheck(_ args:[String],_ text:String,succeeded:Bool)->Bool {
        guard args==["desktop","environments"],let target=runStopCheck else{return false}
        runStopCheck=nil
        guard target==env,setupRun == .stop,!operationCancelled else {return true}
        let automatic=setupRunAutomatic
        func refuse(_ message:String,automaticReason:String="专用窗口还开着") {
            queue=[];setupRun=nil;setupRunAutomatic=false
            if automatic {
                // An automatic follow never leaves a failed run behind; the health banner stays.
                setupRunRecord=nil;setupRunSaveKind = .privateConnection;failed=false
                progress="发现更稳的中转入口，但\(automaticReason)，这次没有自动更新；保护照常运行。终端和 Cindy 里的 Claude 不影响自动更新。"
            } else {
                failed=true;setupRunRecord?.failed = .stop;progress=message
            }
        }
        guard succeeded,let data=text.data(using:.utf8),let rows=(try? JSONSerialization.jsonObject(with:data)) as? [[String:Any]],let row=rows.first(where:{$0["environment"] as? String==env}),let isBusy=row["busy"] as? Bool,let sessions=row["sessions"] as? [[String:Any]] else {
            refuse("暂时无法确认专用窗口是否已退出，保护没有停止。请稍后重试。",automaticReason:"暂时读不到这个环境的会话状态");return true
        }
        consumeEnvironmentCatalog(rows)
        // Guard itself is about to be stopped; CLI sessions (a terminal, Cindy) never block (0.36.16/0.36.19).
        let windows=sessions.filter{!["guard","guard-service","private-engine","cli","cli-child","claude","claude-child","privacy-process"].contains($0["kind"] as? String ?? "")}
        if !windows.isEmpty || (isBusy && sessions.isEmpty) {
            let reasons=Array(Set(windows.compactMap{$0["reason"] as? String})).sorted().joined(separator:"；")
            refuse("请先保存工作，退出这个环境打开的 VSCode 和 Firefox，再重新开始。"+(reasons.isEmpty ? "":reasons)+"\n保护没有停止，什么都没有改。",automaticReason:windows.isEmpty ? "这个环境的会话状态暂时无法确认":"还有"+(reasons.isEmpty ? "专用窗口":reasons)+"");return true
        }
        runStopApproved=env
        run(["guard","stop","--env",env]);return true
    }
    var canRetryPreparation:Bool {preparationRetry?.environment==env || (activePreparation?.environment==env && activePreparation?.ownerRunning==false && ["pending","failed"].contains(activePreparation?.state ?? ""))}
    func retryPreparation() {
        guard !busy else{return}
        if dedicatedEngine,setupRun==nil {
            if setupRunRecord?.environment==env {setupRunRecord?.failed=nil} else {beginSetupRunRecord(stop:false)}
            setupRun = .prepare
        }
        if let retry=preparationRetry,retry.environment==env {run(retry.args,input:retry.input)}
        else if let w=activePreparation,w.environment==env,!w.ownerRunning,["pending","failed"].contains(w.state) {request(["desktop","workflow-resume",w.id])}
    }
    nonisolated static func runtime(_ source:URL) throws -> URL {try RuntimeStore.prepare(source:source)}
    func startStatusMonitoring() {
        guard commandSink==nil,statusMonitor==nil else{return}
        bootstrap()
        statusMonitor=Task { [weak self] in
            while !Task.isCancelled {
                await self?.watchGuard()
                do {try await Task.sleep(for:.seconds(3))} catch {break}
            }
        }
        // Slow inventory reads must never delay the protection-status observer.
        catalogMonitor=Task { [weak self] in
            while !Task.isCancelled {
                await self?.watchEnvironmentCatalog()
                do {try await Task.sleep(for:.seconds(12))} catch {break}
            }
        }
    }
    func stopStatusMonitoring() {statusMonitor?.cancel();statusMonitor=nil;catalogMonitor?.cancel();catalogMonitor=nil}
    func refreshStatusNow() {guard commandSink==nil else{return};Task {await watchGuard()}}
    func refreshAfterForeground() {
        quietCheckAppUpdate()
        guard configured else{return}
        foregroundRefreshPending=true
        refreshStatusNow()
        refreshAccountInBackground()
    }
    /// Reads the viewed environment's account like the status poll: detached,
    /// at most every 10 minutes unless forced, and dropped if the environment,
    /// a foreground command or a newer account read got there first.
    func refreshAccountInBackground(force:Bool=false) {
        guard commandSink==nil,configured,!busy,!accountWatching,let resource=preparedRuntime,!env.isEmpty else{return}
        let selected=env
        if !force,let last=accountCheckedAt[selected],Date().timeIntervalSince(last)>=0,Date().timeIntervalSince(last)<Self.accountRefreshInterval {return}
        accountWatching=true;accountRevision += 1
        let revision=accountRevision
        Task {
            defer {accountWatching=false}
            let json=await Task.detached {() -> String? in
                let p=Process();p.executableURL=resource.appendingPathComponent("node");p.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path,"account-status",selected]
                var vars=ProcessInfo.processInfo.environment;for k in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:k)};vars["CAC_HOME"]=NSHomeDirectory()+"/.cac";p.environment=vars
                let pipe=Pipe();p.standardOutput=pipe;p.standardError=FileHandle.nullDevice;p.standardInput=FileHandle.nullDevice
                do {
                    try p.run()
                    let deadline=DispatchWorkItem {if p.isRunning {p.terminate()}}
                    DispatchQueue.global().asyncAfter(deadline:.now()+15,execute:deadline)
                    defer {deadline.cancel()}
                    let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
                    guard p.terminationStatus==0 else{return nil}
                    return String(data:data,encoding:.utf8)
                } catch {return nil}
            }.value
            // A failed read keeps the previous display; the core cache already labels it as previous.
            guard let json,!busy,env==selected,revision==accountRevision else{return}
            consumeAccountResult(["desktop","account-status",selected],json)
        }
    }
    /// Read-only core query off the main command queue: never sets busy or
    /// bumps statusRevision. The caller drops results that arrive too late.
    /// After a confirmed run has passed its connection check, remove program copies
    /// the backend proves unused (old plugin copies, App and background snapshots).
    /// Background and silent: it never sets busy, never blocks, and a refusal or
    /// failure keeps everything. Not run on App startup.
    func pruneStorageAfterRun() {
        readInBackground(["desktop","storage-auto-prune"],timeout:900) {[weak self] json in
            guard let self,let data=json?.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let count=value["completed"] as? Int,count>0 else{return}
            let bytes=(value["bytes"] as? NSNumber)?.int64Value ?? 0
            self.storageAutoPruneNote="上次准备完成后，自动清理了 \(count) 项不再使用的旧程序副本（\(ByteCountFormatter.string(fromByteCount:bytes,countStyle:.file))）。"
            if !self.busy {self.storageReport=nil;self.storageSelection=[];self.storagePreview=nil}
        }
    }
    /// For AppUpdate.swift: the prepared runtime copy, only when real commands may run.
    var liveRuntimeResource:URL? {commandSink==nil ? preparedRuntime:nil}
    func readInBackground(_ args:[String],timeout:TimeInterval=15,completion:@escaping @MainActor (String?)->Void) {
        guard commandSink==nil,let resource=preparedRuntime else {completion(nil);return}
        // Callers pass ["desktop",action,...] like run(); desktop.cjs takes the action
        // first. Passing "desktop" through made every background read fail
        // ("Unsupported desktop operation") since 0.34.2. Same as readDataPage.
        let coreArgs=args.first=="desktop" ? Array(args.dropFirst()):args
        Task {
            let json=await Task.detached {() -> String? in
                let p=Process();p.executableURL=resource.appendingPathComponent("node");p.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path]+coreArgs
                var vars=ProcessInfo.processInfo.environment;for k in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:k)};vars["CAC_HOME"]=NSHomeDirectory()+"/.cac";p.environment=vars
                let pipe=Pipe();p.standardOutput=pipe;p.standardError=FileHandle.nullDevice;p.standardInput=FileHandle.nullDevice
                do {
                    try p.run()
                    let deadline=DispatchWorkItem {if p.isRunning {p.terminate()}}
                    DispatchQueue.global().asyncAfter(deadline:.now()+timeout,execute:deadline)
                    defer {deadline.cancel()}
                    let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
                    guard p.terminationStatus==0 else{return nil}
                    return String(data:data,encoding:.utf8)
                } catch {return nil}
            }.value
            completion(json)
        }
    }
    func runDesktopCoreBackground(_ args:[String],timeout:TimeInterval=20) async -> (stdout:String,stderr:String,code:Int32) {
        guard let resource=preparedRuntime else {return ("","运行核心尚未准备就绪",1)}
        let coreArgs=args.first=="desktop" ? Array(args.dropFirst()):args
        return await Task.detached {() -> (String,String,Int32) in
            let p=Process();p.executableURL=resource.appendingPathComponent("node")
            p.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path]+coreArgs
            var vars=ProcessInfo.processInfo.environment
            for k in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:k)}
            vars["CAC_HOME"]=NSHomeDirectory()+"/.cac"
            p.environment=vars
            let outPipe=Pipe(),errPipe=Pipe()
            p.standardOutput=outPipe;p.standardError=errPipe;p.standardInput=FileHandle.nullDevice
            do {
                try p.run()
                let deadline=DispatchWorkItem {if p.isRunning {p.terminate()}}
                DispatchQueue.global().asyncAfter(deadline:.now()+timeout,execute:deadline)
                defer {deadline.cancel()}
                let outData=outPipe.fileHandleForReading.readDataToEndOfFile()
                let errData=errPipe.fileHandleForReading.readDataToEndOfFile()
                p.waitUntilExit()
                return (String(data:outData,encoding:.utf8) ?? "",String(data:errData,encoding:.utf8) ?? "",p.terminationStatus)
            } catch {
                return ("",error.localizedDescription,1)
            }
        }.value
    }
    func acceptLiveStatus(_ value:[String:Any]?,environment:String,revision:Int) {
        guard !busy,environment==env,revision==statusRevision else{return}
        // A poll that found nothing new must not redraw the window: every write below publishes only a changed value.
        defer {refreshPresentation()}
        assign(\.foregroundRefreshPending,false)
        guard let value,value["environment"] as? String==env else {
            assign(\.guardState,"unavailable");assign(\.guardExpires,0);assign(\.guardReason,"Guard status observation unavailable");consumeBackground(nil);return
        }
        assign(\.guardState,value["state"] as? String ?? "unavailable");assign(\.guardExpires,value["expiresAt"] as? Double ?? 0)
        assign(\.guardReason,value["reason"] as? String ?? "");assign(\.guardCheckedAt,parseStatusDate(value["checkedAt"]))
        assign(\.checkCertificateStage,(value["checkCertificate"] as? [String:Any])?["stage"] as? String)
        assign(\.exitProbeFallbackHost,(value["exitProbe"] as? [String:Any])?["host"] as? String)
        let diag=value["nodeDiagnosis"] as? [String:Any]
        assign(\.nodeDiagnosisCode,diag?["code"] as? String)
        assign(\.nodeDiagnosisTitle,diag?["title"] as? String)
        assign(\.nodeDiagnosisSuggestion,diag?["suggestion"] as? String)
        assign(\.nodeDiagnosisHop,diag?["hop"] as? String)
        let tPool=value["transitPool"] as? [String:Any]
        assign(\.activeTransit,(value["activeTransit"] as? String) ?? (tPool?["active"] as? String))
        assign(\.transitPoolStrategyLive,tPool?["strategy"] as? String)
        assign(\.transitPoolTotal,tPool?["total"] as? Int ?? 0)
        consumeNodeCertificates(value)
        consumeBackground(value);consumeRegion(value["region"]);consumePrivateNetworkObservation(value["networkObservation"]);consumeProtectionLive(value)
    }
    /// Writes a published value only when it differs, so unchanged poll results stay silent.
    func assign<T:Equatable>(_ path:ReferenceWritableKeyPath<Controller,T>,_ value:T) {if self[keyPath:path] != value {self[keyPath:path]=value}}
    /// Everything on screen that depends on the current time or on an observation time.
    func presentationSignature(_ date:Date)->String {
        let status=workbenchStatus(date),summary=protectionSummary(date)
        return [status.pill,status.title,status.detail,status.actionTitle,String(describing:status.tone),String(describing:status.action),
                summary.title,summary.detail,summary.symbol,summary.kind,backgroundTitle(date),backgroundDetail(date),
                backgroundFresh(date) ? "1":"0",backgroundRouteFresh(date) ? "1":"0",catalogIsFresh ? "1":"0",
                regionReport?.label(date) ?? "",(regionReport?.isFresh(date) ?? false) ? "1":"0",
                privatePlanIsCurrent ? "1":"0",privateRefreshPlanIsCurrent ? "1":"0"].joined(separator:"\u{0}")
    }
    /// Redraws only when a time-derived result changed. Views read the time when they are drawn;
    /// this replaces a redraw of every status view once per second.
    func refreshPresentation() {
        let signature=presentationSignature(Date())
        if signature != lastPresentationSignature {lastPresentationSignature=signature;objectWillChange.send()}
    }
    func startPresentationClock() {
        guard presentationClock==nil else{return}
        lastPresentationSignature=presentationSignature(Date())
        let timer=Timer(timeInterval:1,repeats:true){[weak self] _ in Task {@MainActor in self?.refreshPresentation()}}
        timer.tolerance=0.1;RunLoop.main.add(timer,forMode:.common);presentationClock=timer
    }
    func watchGuard() async {
        guard !busy,!watching,configured,let resource=preparedRuntime,!env.isEmpty else {return}
        watching=true;statusRefreshing=true;refreshPresentation()
        defer {watching=false;statusRefreshing=false;refreshPresentation()}
        let selected=env,revision=statusRevision
        let value=await Task.detached {() -> [String:Any]? in
            let p=Process();p.executableURL=resource.appendingPathComponent("node");p.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path,"live-status",selected]
            var vars=ProcessInfo.processInfo.environment;for k in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:k)};vars["CAC_HOME"]=NSHomeDirectory()+"/.cac";p.environment=vars
            let pipe=Pipe();p.standardOutput=pipe;p.standardError=FileHandle.nullDevice;p.standardInput=FileHandle.nullDevice
            do {
                try p.run()
                let deadline=DispatchWorkItem {if p.isRunning {p.terminate()}}
                DispatchQueue.global().asyncAfter(deadline:.now()+7,execute:deadline)
                defer {deadline.cancel()}
                let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
                guard p.terminationStatus==0 else{return nil}
                return (try? JSONSerialization.jsonObject(with:data)) as? [String:Any]
            } catch {return nil}
        }.value
        acceptLiveStatus(value,environment:selected,revision:revision)
    }
    var otherRunningEnvironments:[IndependentEnvironment] {
        environmentCatalog.filter{$0.environment != env && $0.running}
    }
    var catalogIsFresh:Bool {environmentCatalogObservedAt.map{Date().timeIntervalSince($0)>=0 && Date().timeIntervalSince($0)<30} ?? false}
    var viewedBackgroundLoaded:Bool {backgroundLoaded==true}
    func watchEnvironmentCatalog() async {
        guard !busy,!catalogWatching,let resource=preparedRuntime else{return}
        if let date=environmentCatalogObservedAt,Date().timeIntervalSince(date)<12 {return}
        catalogWatching=true;defer{catalogWatching=false}
        let revision=statusRevision
        let rows=await Task.detached {() -> [[String:Any]]? in
            let p=Process();p.executableURL=resource.appendingPathComponent("node")
            p.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path,"environments"]
            var vars=ProcessInfo.processInfo.environment
            for key in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:key)}
            vars["CAC_HOME"]=NSHomeDirectory()+"/.cac";p.environment=vars
            let pipe=Pipe();p.standardOutput=pipe;p.standardError=FileHandle.nullDevice;p.standardInput=FileHandle.nullDevice
            do {
                try p.run();let deadline=DispatchWorkItem{if p.isRunning{p.terminate()}}
                DispatchQueue.global().asyncAfter(deadline:.now()+15,execute:deadline);defer{deadline.cancel()}
                let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
                guard p.terminationStatus==0 else{return nil}
                return (try? JSONSerialization.jsonObject(with:data)) as? [[String:Any]]
            }catch{return nil}
        }.value
        guard !busy,revision==statusRevision else{return}
        if let rows {consumeEnvironmentCatalog(rows)}else{environmentCatalogObservedAt=nil}
    }
    func dataReadIsCurrent(_ key:String,ticket:UUID,environment:String,revision:Int)->Bool {
        dataReadTickets[key]==ticket && env==environment && statusRevision==revision && !busy
    }
    func cancelDataRead(_ key:String) {
        dataReadTickets[key]=nil
        if let process=dataReadProcesses.removeValue(forKey:key),process.isRunning {process.terminate()}
        readingData.remove(key);dataReadMessages[key]="已取消，可以重新读取。"
    }
    func readDataPage(_ args:[String]) {
        let key=args[1]
        guard !busy,!readingData.contains(key) else{return}
        let selected=env,revision=statusRevision,ticket=UUID(),selection=storageSelection
        dataReadTickets[key]=ticket;readingData.insert(key);dataReadMessages[key]="正在读取，文件较多时可能需要一些时间。你可以继续浏览其他页面。"
        Task {
            do {
                let resource:URL
                if let cached=preparedRuntime {resource=cached} else {
                    let source=Bundle.main.resourceURL!
                    let task:Task<URL,Error>
                    if let preparing=runtimePreparation {task=preparing} else {task=Task.detached {try Controller.runtime(source)};runtimePreparation=task}
                    resource=try await task.value
                    runtimePreparation=nil;preparedRuntime=resource;cleanupObsoleteAppUpdatesOnStartup()
                }
                guard dataReadTickets[key]==ticket else{return}
                let process=Process();process.executableURL=resource.appendingPathComponent("node")
                process.arguments=[resource.appendingPathComponent("core/bin/desktop.cjs").path]+Array(args.dropFirst())
                var vars=ProcessInfo.processInfo.environment
                for k in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] {vars.removeValue(forKey:k)}
                vars["CAC_HOME"]=NSHomeDirectory()+"/.cac";vars["CAC_DATA_PROGRESS"]="1";process.environment=vars
                let pipe=Pipe(),events=Pipe();process.standardOutput=pipe;process.standardError=events;process.standardInput=FileHandle.nullDevice
                try process.run();dataReadProcesses[key]=process
                let reader=Task.detached { [controller=self] in
                    var pending=Data()
                    while true {
                        let chunk=events.fileHandleForReading.availableData;guard !chunk.isEmpty else{break};pending.append(chunk)
                        while let end=pending.firstIndex(of:10) {
                            let line=Data(pending.prefix(upTo:end));pending.removeSubrange(...end)
                            guard let event=(try? JSONSerialization.jsonObject(with:line)) as? [String:Any],event["type"] as? String=="data-progress",let count=event["entries"] as? Int else{continue}
                            await MainActor.run {guard controller.dataReadTickets[key]==ticket else{return};controller.dataReadMessages[key]="正在扫描，当前目录已检查 \(count) 项。可以继续浏览或取消。"}
                        }
                        if pending.count>65536 {pending.removeAll()}
                    }
                }
                let result=await Task.detached {() -> (Data,Int32) in
                    let bytes=pipe.fileHandleForReading.readDataToEndOfFile();process.waitUntilExit();return (bytes,process.terminationStatus)
                }.value
                await reader.value
                guard dataReadTickets[key]==ticket else{return}
                let current=dataReadIsCurrent(key,ticket:ticket,environment:selected,revision:revision)
                dataReadProcesses[key]=nil;dataReadTickets[key]=nil;readingData.remove(key)
                guard current else{dataReadMessages[key]="环境或配置已改变，请重新读取。";return}
                guard result.1==0,let json=String(data:result.0,encoding:.utf8) else{dataReadMessages[key]="读取未完成，上次结果仍保留。请重新读取。";return}
                dataReadMessages[key]=""
                if key=="storage-plan",selection != storageSelection {dataReadMessages[key]="选择已改变，请重新预览。";return}
                if key.hasPrefix("storage-") {_ = consumeStorageResult(args,json)}
                else if key=="data-inventory" {consumeLocalData(key,json)}
                else if key=="data-summary",dataReport==nil {consumeLocalData("data-inventory",json)}
                else if key=="system-history" {consumeNetworkResult(args,json)}
                else if let values=(try? JSONSerialization.jsonObject(with:result.0)) as? [[String:Any]] {
                    history=values.filter{$0["environment"] as? String==selected && $0["state"] as? String=="applied"}.compactMap{$0["id"] as? String}
                    interruptedDeployments=values.filter{$0["environment"] as? String==selected && ["applying","rollback-applying"].contains($0["state"] as? String ?? "")}.compactMap{$0["id"] as? String}
                }
                dataReadDates[key]=Date()
            } catch {
                guard dataReadTickets[key]==ticket else{return}
                runtimePreparation=nil
                dataReadProcesses[key]=nil;dataReadTickets[key]=nil;readingData.remove(key)
                dataReadMessages[key]="无法读取，上次结果仍保留。请重新读取。"
            }
        }
    }
    func run(_ args: [String], input: String? = nil) {
        guard !busy else { return }
        if commandSink==nil,args.first=="desktop",args.count>1,["storage-scan","storage-plan","data-inventory","data-summary","history","system-history"].contains(args[1]) {readDataPage(args);return}
        if beginPreparationCheck(args,input:input) {return}
        if beginRunStopCheck(args) {return}
        if args.first=="browser-protection-recheck" {if args.count==2 {beginBrowserProtectionRecheck(args[1])};return}
        if beginEnvironmentLaunch(args) {return}
        for key in Array(readingData) {cancelDataRead(key)}
        statusRevision += 1
        if args.prefix(2)==["desktop","profile-update-apply"],!profilePlanInputs.isEmpty,profilePlanInputs != deploymentInputs {profilePlanID="";failed=true;progress="预览后设置已改变，请重新预览。";return}
        if args.prefix(2)==["desktop","private-engine-apply"],!privateApplyPlanIsCurrent(args.last ?? "") {privateContinueAfterSave=false;progress="节点设置已改变，请重新预览。";return}
        beginChangeCommand(args)
        beginNetworkCommand(args); if args.prefix(2)==["desktop","browser-check"] {browserCheck=nil;browserCheckOutput=""}; if args.prefix(2)==["desktop","region-check"] {regionReport=nil}; if let commandSink {commandSink(args);return}; if !selectingProfile {save()};busy=true;failed=false;lastArgs=input == nil ? args : [];progress=browserWebOpening ? (args.prefix(2)==["desktop","browser-web"] ? "正在检查浏览器保护并打开专用 Firefox…":"正在检查专用连接，必要时启动保护…"):"正在" + DesktopText.title(args) + "…"
        cancelRequested=false
        let source=Bundle.main.resourceURL!
        Task {
            do {
                let resource:URL
                if let existing=preparedRuntime {resource=existing} else {progress="首次打开需要检查 App 自带的程序，请稍等…";let task:Task<URL,Error>;if let preparing=runtimePreparation {task=preparing} else {task=Task.detached {try Controller.runtime(source)};runtimePreparation=task};resource=try await task.value;runtimePreparation=nil;preparedRuntime=resource;cleanupObsoleteAppUpdatesOnStartup()}
                guard !cancelRequested else {
                    busy=false;progress="已停止准备"
                    _=consumeAppUpdate(args,"",succeeded:false)
                    return
                }
                launch(args,input:input,resource:resource)
            } catch {browserWebOpening=false;browserWebAfterReady=nil;runtimePreparation=nil;busy=false;queue=[];workflowAuto=false;failed = !(error is CancellationError);output=error is CancellationError ? "运行时准备已取消，尚未执行核心命令。" : "无法准备私有运行时："+error.localizedDescription;progress=error is CancellationError ? "已取消准备":"运行时准备失败";_=consumeAppUpdate(args,"",succeeded:false)}
        }
    }
    func launch(_ args:[String],input:String?,resource:URL) {
        progress=browserWebOpening ? (args.prefix(2)==["desktop","browser-web"] ? "正在检查浏览器保护并打开专用 Firefox…":"正在检查专用连接，必要时启动保护…"):"正在" + DesktopText.title(args) + "…"
        let strictPrepare=args.prefix(2)==["desktop","strict-prepare"] || args.prefix(2)==["desktop","vz-prepare"]
        if strictPrepare || args.prefix(2)==["desktop","container-cli-download"] {strictBuildFraction=nil}
        let programReview=args.prefix(2)==["desktop","program-review-run"]
        let writes = args.prefix(2)==["desktop","storage-apply"] || strictPrepare || programReview || args.prefix(2)==["desktop","strict-cleanup"] || args.prefix(2)==["desktop","strict-stop"] || args.prefix(2)==["desktop","strict-selftest"] || args.prefix(2)==["desktop","strict-login-terminal"] || args.prefix(2)==["desktop","strict-identity-rotate"] || args.prefix(2)==["desktop","strict-backend-set"] || args.prefix(2)==["desktop","strict-host-bridge-set"] || args.prefix(2)==["desktop","strict-mounts-set"] || args.prefix(2)==["desktop","vz-rollback"] || args.prefix(2)==["desktop","vz-import-image"] || args.prefix(2)==["desktop","vz-settings-set"] || args.prefix(2)==["desktop","vz-start"] || args.prefix(2)==["desktop","vz-stop"] || args.prefix(2)==["desktop","vz-cleanup"] || args.prefix(2)==["desktop","vz-migrate-env"] || args.prefix(2)==["desktop","keepawake-set"] || args.prefix(2)==["desktop","exit-ip-lock-set"] || args.prefix(2)==["desktop","exit-ip-lock-confirm"] || args.prefix(2)==["desktop","exit-profile-check"] || args.prefix(2)==["privacy","requests"] || args.contains("--apply") || ["program-version-apply","protection-repair-apply","service-transport-check","region-language-apply","protection-dns-check","private-engine-apply","transit-refresh-apply","dev-acceleration-apply","transit-policy-set","subscription-policy","cli-network-sandbox-set","browser-fingerprint-apply","git-guard-quarantine","client-snapshot","party-repair-apply","clash-setup-apply","app-routing-apply","tool-exit-apply","tool-exit-start","tool-exit-stop","tool-exit-remove","tool-exit-discard","enable","disable","create","start","stop","apply","ensure-environment","system-apply","workflow-next","workflow-start","workflow-repair-apply","workflow-resume","workflow-abandon","remove-apply","recovery-apply","browser-blank","browser-web","browser-check","browser-close","region-check","region-enable","profile-update-apply","deployment-apply","open-workspace","terminal-open","ready","data-apply","data-export","data-import","data-temp-clear","environment-create","environment-rename","environment-archive","environment-restore","environment-delete-plan","environment-delete-apply","account-apply","account-login-terminal"].contains(args.dropFirst().first ?? "") || args.first=="rollback"
        cancellable = strictPrepare || programReview || !writes
        if args.prefix(2)==["desktop","workflow-resume"] || args.prefix(2)==["desktop","workflow-repair-apply"] {workflowAuto=true}
        if writes {invalidateStatus()}
        let p=Process();active=p
        p.executableURL=resource.appendingPathComponent("node")
        let desktop=args.first == "desktop"
        p.arguments=[resource.appendingPathComponent(desktop ? "core/bin/desktop.cjs" : "core/bin/cac.cjs").path] + (desktop ? Array(args.dropFirst()) : args)
        var environment=ProcessInfo.processInfo.environment
        for key in ["NODE_OPTIONS","BUN_OPTIONS","ELECTRON_RUN_AS_NODE"] { environment.removeValue(forKey:key) }
        environment["CAC_HOME"]=NSHomeDirectory()+"/.cac";p.environment=environment
        let extensionInstall=args.prefix(2)==["desktop","extension-install"] || args.prefix(2)==["desktop","extension-import"]
        let pipe=Pipe();p.standardOutput=pipe
        let eventPipe=(extensionInstall || strictPrepare || programReview) ? Pipe():nil;p.standardError=eventPipe ?? pipe
        let stdin=Pipe();p.standardInput=stdin
        let ticket=UUID();generation=ticket
        do { try p.run() } catch {
            browserWebOpening=false;browserWebAfterReady=nil;busy=false;active=nil;queue=[];output=error.localizedDescription
            _=consumeAppUpdate(args,"",succeeded:false)
            return
        }
        let eventReader:Task<String,Never>? = eventPipe.map{events in Task.detached { [controller=self] in
            var pending=Data(),diagnostic=""
            while true {
                let bytes=events.fileHandleForReading.availableData;guard !bytes.isEmpty else{break}
                pending.append(bytes)
                while let newline=pending.firstIndex(of:10) {
                    let row=String(decoding:pending.prefix(upTo:newline),as:UTF8.self);pending.removeSubrange(...newline)
                    let consumed=await MainActor.run {guard controller.generation==ticket else{return true};return strictPrepare ? controller.consumeStrictEvent(row):programReview ? controller.consumeProgramReviewEvent(row):controller.consumeExtensionEvent(row)}
                    if !consumed && diagnostic.utf8.count<131072 {diagnostic += row+"\n"}
                }
                if pending.count>131072 {pending.removeAll()}
            }
            if !pending.isEmpty {let row=String(decoding:pending,as:UTF8.self);let consumed=await MainActor.run {guard controller.generation==ticket else{return true};return strictPrepare ? controller.consumeStrictEvent(row):programReview ? controller.consumeProgramReviewEvent(row):controller.consumeExtensionEvent(row)};if !consumed {diagnostic += String(row.prefix(8192))}}
            return diagnostic
        }}
        if let input {stdin.fileHandleForWriting.write(Data(input.utf8))};try? stdin.fileHandleForWriting.close()
        Task {
            var result=await Task.detached { () -> (String,Int32) in
                let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
                return (String(data:data,encoding:.utf8) ?? "无法读取输出",p.terminationStatus)
            }.value
            if let eventReader {let diagnostic=await eventReader.value;if result.1 != 0,!diagnostic.isEmpty {result.0 += "\n"+diagnostic}}
            guard generation==ticket else{return}
            let visibleOutput=result.0.replacingOccurrences(of:#"("displayEmail"\s*:\s*)"(?:\\.|[^"\\])*""#,with:"$1\"[已隐藏]\"",options:.regularExpression)
            busy=false;active=nil;failed=result.1 != 0;output="退出状态：\(result.1)\n"+visibleOutput;progress=result.1==0 ? DesktopText.success(args,dedicated:dedicatedEngine) : "没有完成，请查看原因";lastResultTitle=DesktopText.title(args)
            transcript += "\n" + DesktopText.title(args) + " · " + (result.1==0 ? "完成" : "失败")
            if transcript.count>4000 {transcript=String(transcript.suffix(4000))}
            if consumePreparationCheck(args,result.0,succeeded:result.1==0) {return}
            if consumeRunStopCheck(args,result.0,succeeded:result.1==0) {return}
            if consumeBrowserProtectionRecheck(args,result.0,succeeded:result.1==0) {return}
            if consumeAppUpdate(args,result.0,succeeded:result.1==0) {return}
            if result.1==0 {
                rememberResult(args);consumeProtectionCommand(args,result.0)
                if continueBrowserWebAfterReady(args,succeeded:true) {return}
                if args.prefix(2)==["desktop","browser-web"] {browserWebOpening=false}
                if consumeEnvironmentResult(args,result.0) {return}
                if consumeAccountResult(args,result.0) {return}
                if consumeBackendMigrationResult(args,result.0) {return}
                if consumeStrictResult(args,result.0) {return}
                if consumeProgramReviewResult(args,result.0) {return}
                if consumeStorageResult(args,result.0) {return}
                if args.prefix(2)==["desktop","browser-transport-plan"],let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {browserTransportPlan=value["id"] as? String ?? "";browserTransportPreview=(value["to"] as? String)=="standard" ? "下次打开专用 Firefox 时恢复 HTTP/2 协商。代理、DNS、HTTPS 证书校验和登录资料保留。":"下次打开专用 Firefox 时使用 HTTP/1.1，避开已观察到的并发加载问题。HTTPS 加密和其他保护保留。"}
                if args.prefix(2)==["desktop","browser-transport-apply"] {browserTransportPlan="";browserTransportPreview="";queue=[["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","browser-fingerprint-plan"],let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {browserFingerprintPlan=value["id"] as? String ?? "";browserFingerprintPreview=(value["to"] as? String)=="natural" ? "下次打开时使用标准隐私，保留字体限制，清除增强模式的站点例外。网页可能读到更多设备特征。":"下次打开时使用增强隐私，启用额外的画布保护和窗口灰边。部分页面可能显示异常。"}
                if args.prefix(2)==["desktop","browser-fingerprint-apply"] {browserFingerprintPlan="";browserFingerprintPreview="";queue=[["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","cli-network-sandbox-set"],let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {cliNetworkSandboxMode=value["mode"] as? String ?? cliNetworkSandboxMode;queue=[["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","keepawake-status"] || args.prefix(2)==["desktop","keepawake-set"],let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {consumeKeepawake(value)}
                if args.prefix(2)==["desktop","git-guard-inspect"],let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {
                    let isRepo=value["isGitRepo"] as? Bool ?? false
                    let findings=value["findings"] as? [[String:Any]] ?? []
                    gitGuardFindings=findings
                    gitGuardSummary = !isRepo ? "当前所选目录不是 Git 仓库。" : findings.isEmpty ? "没有发现已知的危险 Git 配置或可执行 Hook。这项检查只覆盖常见的执行入口，不能证明仓库完全安全。" : "发现 \(findings.count) 项可能触发宿主机执行的 Git 配置或 Hook，请核查。"
                }
                if args.prefix(2)==["desktop","git-guard-quarantine"],!project.isEmpty {queue=[["desktop","git-guard-inspect",project]]}
                if ["firefox-update-status","firefox-update-disable","firefox-update-enable"].contains(args.dropFirst().first ?? ""),args.first=="desktop",let data=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {firefoxUpdates=FirefoxUpdates(value)}
                if args.first=="desktop",let action=args.dropFirst().first,action.hasPrefix("app-routing-") {consumeAppRouting(action,result.0)}
                if args.first=="desktop",let action=args.dropFirst().first,action.hasPrefix("tool-exit-") {toolExitError="";consumeToolExit(action,result.0)}
                consumeNetworkResult(args,result.0)
                consumeChangeResult(args,result.0)
                consumeSubscriptionResult(args,result.0)
                consumeManualNodeResult(args,result.0)
                consumeConnectionResult(args,result.0)
                consumeSpeedResult(args,result.0)
                if ["clash-setup-plan","clash-setup-apply"].contains(args.dropFirst().first ?? ""),args.first=="desktop" {consumeClashSetup(args,result.0)}
                if args.prefix(2)==["desktop","extension-import"] {extensionImportFinished(result.0)}
                else if args.count>2,args.prefix(2)==["desktop","extension-install"],args[2]==containerPanelExtension?.version {pluginInstallProgress="隔离容器用的插件 \(args[2]) 已下载并核对。";queue=[["desktop","discover"]]}
                else if args.prefix(2)==["desktop","extension-install"] || args.prefix(2)==["desktop","extension-status"],let bytes=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] {consumeManagedExtension(value,stage:args[1]=="extension-install" && args.count==2);if args[1]=="extension-install" && args.count>2 {queue=[["desktop","program-versions",env]];pluginInstallProgress="配套安装文件已下载，当前程序没有更换。请预览要使用的版本。"}}
                consumeProgramVersionResult(args,result.0)
                if args.prefix(2)==["guard","stop"],programVersionPlan != nil {queue=[["desktop","program-versions",env],["desktop","dashboard",env]]}
                if !requestedEnvironment.isEmpty && !cancelRequested && !environmentSwitchBatchActive && (args.prefix(2)==["guard","stop"] || args.prefix(2)==["desktop","browser-close"]) {
                    queue.append(["desktop","environment-switch-check",requestedEnvironment])
                }
                if args.prefix(2)==["desktop","private-engine-apply"] {queue=[["desktop","profile",env],["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","open-workspace"],let raw=args.last,let bytes=raw.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:String],value["env"]==env,let path=value["project"] {recordProject(path,mode:.vscode)}
                if args.prefix(2)==["desktop","terminal-open"] || args.prefix(2)==["desktop","account-login-terminal"] || args.prefix(2)==["desktop","strict-login-terminal"] {queue=[];openPreparedTerminal(result.0,forLogin:args[1] != "terminal-open");return}
                if args.first=="desktop",let action=args.dropFirst().first,action.hasPrefix("data-") {consumeLocalData(action,result.0);if ["data-apply","data-import","data-temp-clear"].contains(action) {dataPreview=nil;queue=[["desktop","dashboard",env],["desktop","data-inventory",env]]}}
                if args.first=="desktop",let action=args.dropFirst().first,action.hasPrefix("workflow-"),let data=result.0.data(using:.utf8) {
                    if action=="workflow-repair-plan",let plan=try? JSONDecoder().decode(WorkflowRepairPlan.self,from:data),plan.environment==env {workflowRepairPlan=plan}
                    else if action=="workflow-list",let items=try? JSONDecoder().decode([SetupProgress].self,from:data) {workflow=items.first(where:{!["completed","abandoned"].contains($0.state)}) ?? items.first;reconcileJourney();if items.isEmpty {progress="这套配置还没有设置记录。"}}
                    else if let item=try? JSONDecoder().decode(SetupProgress.self,from:data) {
                        workflow=item
                        if action=="workflow-repair-apply" {workflowRepairPlan=nil}
                        if item.environment==env && item.state=="completed" {configurationBaseline=currentChangeValues;clearPluginDraft();journeyInspection=nil;setChangeFlow("deploy")}
                        if item.state=="failed" {failed=true;progress=hint(item.error ?? "");preparationIssue=progress;preparationNoticeRevision += 1;workflowAuto=false;setupRun=nil;lastArgs=["desktop","workflow-resume",item.id]}
                        else if item.state=="completed" {progress=dedicatedEngine ? "专用程序已准备。接下来核对要写入的后台设置。":"专用程序已准备。接下来查看改动，再写入 Clash。";resultSummary=progress;workflowAuto=false;configured=true;queue=[deploymentArgs(false),["desktop","dashboard",env]]}
                        else if item.state=="pending" && workflowAuto && !cancelRequested {queue=[["desktop","workflow-next",item.id]]}
                    }
                }
                if args.prefix(2)==["desktop","browser-check"],let bytes=result.0.data(using:.utf8) {browserCheck=try? JSONDecoder().decode(BrowserCheckReport.self,from:bytes);browserCheckOutput=result.0}
                if args.prefix(2)==["desktop","region-check"],let bytes=result.0.data(using:.utf8) {regionReport=try? JSONDecoder().decode(RegionReport.self,from:bytes)}
                if args.prefix(2)==["desktop","region-enable"] {invalidateStatus();deploymentChanged();setChangeFlow("prepare");resultSummary="出口地区保护已启用。请退出专用窗口，重新准备专用程序并写入后台设置。";queue=[["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","browser-status"],let data=result.0.data(using:.utf8),let p=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {let state=p["state"] as? String ?? "";browserState=state=="running" ? "专用 Firefox 正在运行":state=="stopped" ? "未运行":"进程身份无法确认"}
                if args.prefix(2)==["desktop","live-status"],let bytes=result.0.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] {acceptLiveStatus(value,environment:env,revision:statusRevision)}
                if args.prefix(2)==["guard","status"],let data=result.0.data(using:.utf8),let p=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {guardState=p["state"] as? String ?? "unavailable";guardExpires=p["expiresAt"] as? Double ?? 0;guardReason=p["reason"] as? String ?? "";guardCheckedAt=parseStatusDate(p["checkedAt"]);consumeBackground(p);consumeRegion(p["region"])}
                if args.prefix(2)==["desktop","profile-update-plan"],let data=result.0.data(using:.utf8),let p=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {profilePlanID=p["id"] as? String ?? "";profilePlanInputs=deploymentInputs;let names=["expectedNode":"出口节点","nodeProvider":"节点来源","routeRoot":"专用出口分组","expectedCountry":"预期国家","upstream":"专用入口","guardPort":"后台保护端口","binary":"Claude 程序","extension":"Claude 专用插件","controller":"控制接口","proxyClient":"代理客户端","proxyClientBinding":"客户端关联","networkPolicy":"DNS 与 IPv6 策略的检查路径"];profileChanges=(p["changes"] as? [String] ?? []).map{names[$0] ?? $0}.joined(separator:"、");if let rebound=p["policyRebound"] as? [String:Any],rebound["preservesDNSSettings"] as? Bool==true,rebound["preservesIPv6Policy"] as? Bool==true {profileChanges += "。沿用原 DNS / IPv6 设置，仅改为检查新客户端。"}}
                if args.prefix(2)==["desktop","profile-update-apply"] {profilePlanID="";deploymentChanged();progress="修改和准备目标已记录。请继续准备插件、浏览器和 Clash 配置。";resultSummary=progress;queue=[["desktop","profile",env],["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","remove-plan"] {removalPlan=result.0;if let data=result.0.data(using:.utf8),let p=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {removalCount=(p["actions"] as? [Any] ?? []).count}}
                if args.prefix(2)==["desktop","remove-apply"] {removalPlan="";removalCount=0}
                if args.prefix(2)==["desktop","recovery-plan"] {recoveryReady=true}
                if args.prefix(2)==["desktop","recovery-apply"] {recoveryReady=false}

                if args == ["desktop","discover"],let data=result.0.data(using:.utf8),let r=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {
                    consumeDiscovery(r)
                    if automaticStartup {automaticStartup=false;if environments.contains(env) || environmentCatalog.contains(where:{$0.environment==env}) {selectingProfile=true;let draft=environmentCatalog.first{$0.environment==env}?.configured == false;profileIsDraft=draft;queue=[["desktop",draft ? "draft":"profile",env],["desktop","dashboard",env],["desktop","workflow-list",env]]}else{queue=[["desktop","dashboard",env],["desktop","workflow-list",env]]}}
                }
                if args.prefix(2)==["desktop","nodes"] {consumeProxyNodes(result.0)}
                if ["profile","draft"].contains(args.dropFirst().first ?? ""),args.first=="desktop",let data=result.0.data(using:.utf8),let values=(try? JSONSerialization.jsonObject(with:data)) as? [String:String] {
                    consumeProfile(values)
                    if args[1]=="draft" {configured=false;journeyInspection=usesPrivateConnection ? 1:nil;page="设置向导";queue=[["desktop","discover"]]}
                    else if queue.isEmpty {queue=[["desktop","dashboard",env],["desktop","workflow-list",env]]}
                }
                if args.prefix(2)==["desktop","dashboard"],let data=result.0.data(using:.utf8),let values=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {consumeDashboard(values)}
                if args.prefix(2)==["desktop","deployment-plan"] {readPlan(result.0)}
                if args.prefix(2)==["desktop","deployment-apply"] {deploymentPlanID="";deploymentReviewed=false;journeyInspection=nil;queue=[["desktop","dashboard",env]]}
                if args.prefix(2)==["desktop","ready"],args.last==env {
                    if setupRun == .start {setupRunRecord?.readyPassed=true}
                    // A later successful check after the run stopped at its last step completes it.
                    else if setupRun==nil,setupRunRecord?.environment==env,setupRunRecord?.failed == .start {setupRunRecord?.failed=nil;setupRunRecord?.finished=true;pruneStorageAfterRun()}
                }
                if args.prefix(2)==["desktop","ready"] || args.prefix(2)==["desktop","open-workspace"] {queue=[["desktop","dashboard",env],["network","system"]]}
                if args.prefix(2)==["desktop","history"],let data=result.0.data(using:.utf8),let values=(try? JSONSerialization.jsonObject(with:data)) as? [[String:Any]] {history=values.filter{$0["environment"] as? String == env && $0["state"] as? String == "applied"}.compactMap{$0["id"] as? String};interruptedDeployments=values.filter{$0["environment"] as? String == env && ["applying","rollback-applying"].contains($0["state"] as? String ?? "")}.compactMap{$0["id"] as? String}}
                if writes {environmentCatalogObservedAt=nil}
                if writes && queue.isEmpty && !workflowAuto && !(args.first=="desktop" && (args.dropFirst().first ?? "").hasPrefix("workflow-")) {queue=[["desktop","dashboard",env]]}
                if !queue.isEmpty { let next=queue.removeFirst();run(next) }
                else if setupResumeSaveAfterPreview && args.prefix(2)==["desktop","private-engine-plan"] {
                    setupResumeSaveAfterPreview=false
                    if let plan=privateConnectionPlan,privatePlanIsCurrent,setupRun != nil {saveInRun(plan.id)}
                    else {setupRun=nil}
                }
                else if continueEnvironmentSwitchBatch(after:args) {}
                else if programPreparationAfterSave && args.prefix(2)==["desktop","program-versions"] {programPreparationAfterSave=false;setup()}
                else if privateContinueAfterSave && args.prefix(2)==["desktop","dashboard"] {privateContinueAfterSave=false;runSetupThrough()}
                else if continueSpeedFlows(after:args) {}
                else if backendFollowUpsDue {continueBackendFollowUps()}
                else {continueSetupRun(after:args)}
            } else {strictBuildFraction=nil;if strictPrepare {strictBuildProgress=""};if args.prefix(2)==["desktop","transit-refresh-plan"] {noteTransitRefreshFailure(result.0)};transitRefreshPlanning=false;transitRefreshAutomatic=false;transitRefreshPlanID="";transitRefreshPlanChanged=false;setupResumeSaveAfterPreview=false;environmentSwitchStopQueue=[];environmentSwitchBatchActive=false;let lowerErr=result.0.lowercased();if lowerErr.contains("protected vscode") || lowerErr.contains("cac vscode wrapper drift") {deploymentChanged();setChangeFlow("prepare")};if args.first=="desktop",(args.dropFirst().first ?? "").hasPrefix("tool-exit-") {toolExitError=hint(result.0);refreshToolExitsInBackground()};if args.first=="desktop",(args.dropFirst().first ?? "").hasPrefix("workflow-") {preparationIssue=hint(result.0);preparationNoticeRevision += 1};programPreparationAfterSave=false;browserWebOpening=false;browserWebAfterReady=nil;let failureHint=hint(result.0);let isEnvAction=args.first=="desktop" && ["environment-delete-plan","environment-delete-apply","environment-archive","environment-restore","environment-rename","environment-create"].contains(args.dropFirst().first ?? "");resultSummary=isEnvAction ? failureHint : "";if isEnvAction {environmentNotice=failureHint};privateContinueAfterSave=false;setupRun=nil;queue=[];backendMigrationFollowUps=[];networkCommandFailed(args);subscriptionCommandFailed(args);manualNodeCommandFailed(args);workflowAuto=false;selectingProfile=false;automaticStartup=false;progress=failureHint;accountCommandFailed(args,reason:result.0);if extensionInstall {extensionInstallDidFail(result.0,cancelled:cancelRequested)};if args.prefix(2)==["desktop","data-apply"] {dataPreview=nil;dataReport=nil};if args.first=="desktop",(args.dropFirst().first ?? "").hasPrefix("storage-") {storagePreview=nil;storageSelection=[];if args.prefix(2)==["desktop","storage-apply"] {storageReport=nil}}}
        }
        if let timeout=Self.commandTimeout(args) {Task { try? await Task.sleep(for:.seconds(timeout));if generation==ticket && busy && cancellable {queue=[];progress="操作超时，正在停止";if p.isRunning {p.terminate()}} }}
    }

}

extension Controller {
    func consumeKeepawake(_ value:[String:Any]) {
        if let enabled=value["enabled"] as? Bool {keepawakeEnabled=enabled}
        if let battery=value["battery"] as? [String:Any] {
            keepawakeBatteryLow=battery["lowBattery"] as? Bool ?? false
        }
    }
    func refreshKeepawake() {
        readInBackground(["desktop","keepawake-status"]) {[weak self] json in
            guard let self,let data=json?.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {return}
            self.consumeKeepawake(value)
        }
    }
    func setKeepawake(_ enabled:Bool) {
        run(["desktop","keepawake-set", enabled ? "true" : "false"])
    }
    func persistEnvironmentSelectionIntent() {
        defaults.set(requestedEnvironment,forKey:"cac.environment.pending")
        defaults.set(requestedEnvironmentFresh,forKey:"cac.environment.pendingFresh")
    }
    func clearEnvironmentSelectionIntent() {
        requestedEnvironment="";requestedEnvironmentFresh=false;environmentSwitchBlockers=[];environmentSwitchStopQueue=[];environmentSwitchBatchActive=false;environmentLaunchContinuation=nil;environmentLaunchAdmitted=false;browserWebOpening=false;browserWebAfterReady=nil;persistEnvironmentSelectionIntent()
    }
    private static let autoStoppableBlockerKinds:Set<String> = ["strict-container","browser","guard","guard-service","private-engine","service-start"]
    var autoStoppableSwitchBlockers:[EnvironmentSwitchBlocker] {
        environmentSwitchBlockers.filter { b in
            let isArchived = environmentCatalog.first(where:{$0.environment==b.environment})?.archived == true
            return !isArchived && (Self.autoStoppableBlockerKinds.contains(b.kind) || b.action=="strict-stop")
        }
    }
    var manualSwitchBlockers:[EnvironmentSwitchBlocker] {
        environmentSwitchBlockers.filter { b in
            let isArchived = environmentCatalog.first(where:{$0.environment==b.environment})?.archived == true
            return isArchived || (!Self.autoStoppableBlockerKinds.contains(b.kind) && b.action != "strict-stop")
        }
    }
    var canOneClickStopAndSwitch:Bool {
        !requestedEnvironment.isEmpty && !autoStoppableSwitchBlockers.isEmpty && manualSwitchBlockers.isEmpty
    }
    /// Ordered safe shutdown commands for multi-environment switch: containers -> dedicated Firefox -> Guard.
    func buildEnvironmentSwitchStopCommands()->[[String]] {
        var containerEnvs:[String]=[]
        var browserEnvs:[String]=[]
        var guardEnvs:[String]=[]
        for b in autoStoppableSwitchBlockers {
            if b.kind=="strict-container" || b.action=="strict-stop" {
                if !containerEnvs.contains(b.environment) {containerEnvs.append(b.environment)}
            } else if b.kind=="browser" {
                if !browserEnvs.contains(b.environment) {browserEnvs.append(b.environment)}
            } else if ["guard","guard-service","private-engine","service-start"].contains(b.kind) {
                if !guardEnvs.contains(b.environment) {guardEnvs.append(b.environment)}
            }
        }
        return containerEnvs.map{["desktop","strict-stop",$0]}
            + browserEnvs.map{["desktop","browser-close",$0]}
            + guardEnvs.map{["guard","stop","--env",$0]}
    }
    var environmentSwitchStopStepLabels:[String] {
        buildEnvironmentSwitchStopCommands().map { cmd in
            if cmd.prefix(2)==["desktop","strict-stop"],let id=cmd.last {return "停止“\(environmentTitle(id))”的隔离容器"}
            if cmd.prefix(2)==["desktop","browser-close"],let id=cmd.last {return "退出“\(environmentTitle(id))”的专用 Firefox"}
            if cmd.prefix(2)==["guard","stop"],let id=cmd.last {return "停止“\(environmentTitle(id))”的后台保护"}
            return DesktopText.title(cmd)
        } + ["重新检查并切换到“\(environmentTitle(requestedEnvironment))”"]
    }
    func startEnvironmentSwitchStopAll() {
        guard !busy,canOneClickStopAndSwitch else {return}
        let cmds=buildEnvironmentSwitchStopCommands()
        guard !cmds.isEmpty else {return}
        environmentSwitchBatchActive=true
        environmentSwitchStopQueue=Array(cmds.dropFirst())
        run(cmds[0])
    }
    @discardableResult func continueEnvironmentSwitchBatch(after args:[String])->Bool {
        guard environmentSwitchBatchActive else {return false}
        guard !requestedEnvironment.isEmpty,!cancelRequested else {
            environmentSwitchBatchActive=false;environmentSwitchStopQueue=[];return false
        }
        if !environmentSwitchStopQueue.isEmpty {
            let next=environmentSwitchStopQueue.removeFirst()
            run(next)
            return true
        }
        environmentSwitchBatchActive=false
        guard args.prefix(2) != ["desktop","environment-switch-check"] else {return false}
        run(["desktop","environment-switch-check",requestedEnvironment])
        return true
    }
    func refreshEnvironmentCatalog() {guard !busy else{return};run(["desktop","environments"])}
    func consumeEnvironmentCatalog(_ rows:[[String:Any]]) {
        assign(\.environmentCatalog,rows.compactMap(IndependentEnvironment.init))
        environmentCatalogObservedAt=Date()
        var labels=environmentLabels;for row in environmentCatalog {labels[row.environment]=row.label}
        if labels != environmentLabels {environmentLabels=labels;defaults.set(environmentLabels,forKey:"cac.environment.labels")}
        assign(\.environments,Array(Set(environments+environmentCatalog.map(\.environment))).sorted())
        refreshPresentation()
    }
    func createEnvironment(_ label:String) {
        guard !busy,Self.validEnvironmentLabel(label) else{return}
        save()
        let value=["label":label.trimmingCharacters(in:.whitespacesAndNewlines)]
        guard let data=try? JSONSerialization.data(withJSONObject:value),let json=String(data:data,encoding:.utf8) else{return}
        environmentNotice="";run(["desktop","environment-create",json])
    }
    // A sidebar selection only loads this environment's saved view and draft.
    // Launchers retain the cross-process admission check; viewing is not activation.
    func requestEnvironmentSelection(_ name:String,fresh:Bool=false) {
        guard !busy else{return}
        clearEnvironmentSelectionIntent()
        // Global pages do not belong to the selected environment. Clicking its
        // row must return to it even when its ID has not changed. Do not reload
        // the same profile: that would discard the draft currently being edited.
        if ["设置与帮助","应用与系统设置","设置向导","本地资料","程序与存储","管理归档环境","高级与修复"].contains(page) {page="工作台"}
        guard name != env else{return}
        selectConfiguration(name,fresh:fresh || environmentCatalog.first{$0.environment==name}?.configured == false)
    }
    func requestEnvironmentUse() {
        guard !busy else{return}
        guard configurationCanLaunch else {openSetupJourney();progress=launchBlockReason;return}
        run(["desktop","ready",env])
    }
    var browserWebCanLaunch:Bool {
        !currentEnvironmentArchived && configured && !settingsUnsettled && !changeFlowBlocksLaunch && setupEvidence?.deploymentCurrent != false && FileManager.default.isExecutableFile(atPath:firefox)
    }
    var browserWebBlockReason:String {
        if currentEnvironmentArchived {return "这个环境已归档，请先恢复。"}
        if !configured {return "先为这个环境设置专用连接和 Firefox。"}
        if !FileManager.default.isExecutableFile(atPath:firefox) {return "没有找到专用 Firefox，请检查浏览器位置。"}
        return launchBlockReason
    }
    func openClaudeWeb() {
        guard !busy else{return}
        guard browserWebCanLaunch else {progress=browserWebBlockReason;openSetupJourney();return}
        run(["desktop","browser-web",env])
    }
    // Only an explicit web-open intent can continue from route preparation.
    // The core browser launcher still rechecks Guard, region and profile ownership.
    func continueBrowserWebAfterReady(_ args:[String],succeeded:Bool)->Bool {
        guard args.prefix(2)==["desktop","ready"],let target=browserWebAfterReady else{return false}
        browserWebAfterReady=nil
        guard succeeded,!cancelRequested,target==env,args.last==target,browserWebCanLaunch else {browserWebOpening=false;return false}
        environmentLaunchAdmitted=true
        run(["desktop","browser-web",target]);return true
    }
    func canContinueEnvironmentLaunch(_ args:[String])->Bool {
        if args.prefix(2)==["desktop","browser-web"] {return browserWebCanLaunch}
        if args.prefix(2)==["desktop","ready"] {
            return !currentEnvironmentArchived && protectionCanStart
        }
        return configurationCanLaunch
    }
    func beginEnvironmentLaunch(_ args:[String])->Bool {
        guard args.first=="desktop",["ready","open-workspace","terminal-open","browser-web","browser-check","account-login-terminal"].contains(args.dropFirst().first ?? "") else{return false}
        if args==["desktop","ready",env],browserProtectionNeedsRecheck,canContinueEnvironmentLaunch(args) {requestBrowserProtectionRecheck();return true}
        if environmentLaunchAdmitted {environmentLaunchAdmitted=false;return false}
        guard canContinueEnvironmentLaunch(args) else {openSetupJourney();progress=args.prefix(2)==["desktop","browser-web"] ? browserWebBlockReason:launchBlockReason;return true}
        requestedEnvironment=env;requestedEnvironmentFresh=false;environmentSwitchBlockers=[]
        environmentLaunchContinuation=args;browserWebOpening=args.prefix(2)==["desktop","browser-web"];environmentNotice="";persistEnvironmentSelectionIntent()
        run(["desktop","environment-switch-check",env]);return true
    }
    func retryEnvironmentSelection() {
        guard !busy,!requestedEnvironment.isEmpty else{return}
        guard requestedEnvironment==env else {clearEnvironmentSelectionIntent();return}
        guard canContinueEnvironmentLaunch(environmentLaunchContinuation ?? ["desktop","ready",env]) else {clearEnvironmentSelectionIntent();openSetupJourney();return}
        run(["desktop","environment-switch-check",env])
    }
    func viewBlockingEnvironment(_ name:String) {
        guard !busy else{return}
        // This action only returns to the owner to stop it. It never retargets
        // a running window or starts another environment.
        if name != env {selectConfiguration(name,fresh:environmentCatalog.first{$0.environment==name}?.configured == false)}
        page="工作台"
    }
    func renameEnvironment(_ name:String,label:String) {
        guard !busy,Self.validEnvironmentLabel(label),let data=try? JSONSerialization.data(withJSONObject:["env":name,"label":label.trimmingCharacters(in:.whitespacesAndNewlines)]),let json=String(data:data,encoding:.utf8) else{return}
        run(["desktop","environment-rename",json])
    }
    @discardableResult func consumeEnvironmentResult(_ args:[String],_ json:String)->Bool {
        guard args.first=="desktop",let action=args.dropFirst().first,["environments","environment-create","environment-rename","environment-archive","environment-restore","environment-delete-plan","environment-delete-apply","environment-switch-check"].contains(action),let data=json.data(using:.utf8) else{return false}
        if action=="environments",let rows=(try? JSONSerialization.jsonObject(with:data)) as? [[String:Any]] {
            consumeEnvironmentCatalog(rows)
            if !cancelRequested,!queue.isEmpty {let next=queue.removeFirst();run(next)}
            return true
        }
        guard let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {failed=true;environmentNotice="环境记录无法读取，请重新检查。";return true}
        if action=="environment-delete-plan" {
            guard let preview=try? JSONDecoder().decode(EnvironmentDeletionPreview.self,from:data) else {failed=true;environmentNotice="删除范围无法读取，请重新预览。";return true}
            environmentDeletion=preview;return true
        }
        if action=="environment-delete-apply" {
            guard value["state"] as? String=="deleted",let name=value["environment"] as? String else {return true}
            finishEnvironmentDeletion(name)
            let credentials=value["credentials"] as? [String:Any]
            environmentNotice="这个环境的本地资料和内部备份已删除。"+(credentials?["state"] as? String == "scoped" ? "已检查并清除本环境的已知钥匙串条目。":"系统钥匙串资料未检查，仍保留。")+((value["requiresClashReload"] as? Bool)==true ? "旧接入已撤下，请在对应 Clash 客户端重载配置。":"")
            return true
        }
        if action=="environment-create" {
            guard let name=value["environment"] as? String else {failed=true;environmentNotice="新环境没有返回可用的编号，请重新读取环境列表。";return true}
            var row=value;row["configured"]=false;row["state"]="draft";row["kind"]="fresh"
            let existing:[[String:Any]]=environmentCatalog.filter{$0.environment != name}.map { item in
                ["environment":item.environment,"label":item.label,"state":item.state,"configured":item.configured,"running":item.running,"sessions":item.sessionReasons.map{["reason":$0,"kind":item.uncertainStatus ? "unknown":"session"]},"node":item.node,"country":item.country,"account":["state":item.savedAccount.isEmpty ? "unbound":"saved","maskedEmail":item.savedAccount],"kind":item.fresh ? "fresh":"legacy"]
            }
            consumeEnvironmentCatalog(existing+[row])
            environmentNotice="“"+environmentTitle(name)+"”已创建。设备身份是新生成的，创建时没有导入旧登录或浏览器资料。"
            requestEnvironmentSelection(name,fresh:true)
            return true
        }
        if action=="environment-switch-check" {
            guard let checked=value["environment"] as? String,checked==requestedEnvironment else {return true}
            if value["allowed"] as? Bool==true {
                let name=requestedEnvironment,fresh=requestedEnvironmentFresh
                let next=environmentLaunchContinuation ?? ["desktop","ready",name]
                clearEnvironmentSelectionIntent()
                guard name==env,!fresh,!cancelRequested,canContinueEnvironmentLaunch(next) else {return true}
                if next.prefix(2)==["desktop","browser-web"],!backgroundRouteFresh(Date()) {
                    browserWebOpening=true;browserWebAfterReady=name
                    environmentLaunchAdmitted=true
                    run(["desktop","ready",name])
                } else {
                    browserWebOpening=next.prefix(2)==["desktop","browser-web"]
                    environmentLaunchAdmitted=true
                    run(next)
                }
            } else {
                environmentSwitchBlockers=(value["blockers"] as? [[String:Any]] ?? []).compactMap(EnvironmentSwitchBlocker.init)
                environmentNotice="先处理下面列出的旧窗口，再切换到“"+environmentTitle(requestedEnvironment)+"”。"
            }
            return true
        }
        if action=="environment-rename",let name=value["environment"] as? String,let label=value["label"] as? String {environmentLabels[name]=label;defaults.set(environmentLabels,forKey:"cac.environment.labels")}
        environmentNotice=action=="environment-archive" ? "环境已归档，设备身份、账号和浏览器资料都保留。恢复后可以继续使用。":action=="environment-restore" ? "环境已恢复。使用前仍会检查程序和连接。":"环境名称已更新，设备身份和登录资料没有改变。"
        if action=="environment-restore",!requestedEnvironment.isEmpty,!cancelRequested {
            queue.append(["desktop","environment-switch-check",requestedEnvironment])
        }
        run(["desktop","environments"])
        return true
    }
}

struct ProxyClientItem:Identifiable {
    let id:String
    let title:String
    let installed:Bool
    let appPath:String
    let sockets:[String]
    let controllerURLs:[String]
    let associatedScript:String
    let scripts:[String]
    init?(_ value:[String:Any]) {
        guard let id=value["id"] as? String,["verge","party"].contains(id) else{return nil}
        self.id=id;title=value["title"] as? String ?? (id=="party" ? "Clash Party":"Clash Verge")
        installed=value["installed"] as? Bool ?? false;appPath=value["appPath"] as? String ?? ""
        sockets=value["sockets"] as? [String] ?? []
        controllerURLs=(value["configs"] as? [[String:Any]] ?? []).compactMap{$0["controllerURL"] as? String}.filter{!$0.isEmpty}
        associatedScript=(value["scriptAssociation"] as? [String:Any])?["path"] as? String ?? ""
        scripts=value["scripts"] as? [String] ?? []
    }
}

extension Controller {
    var proxyClientTitle:String {proxyClient=="party" ? "Clash Party":"Clash Verge"}
    var selectedProxyClient:ProxyClientItem? {proxyClients.first{$0.id==proxyClient}}
    var proxySelectionRequired:Bool {!usesPrivateConnection && !proxyClientConfirmed}
    var proxyClientChangePending:Bool {!usesPrivateConnection && configured && proxyClient != savedProxyClient}
    var proxyReloadInstruction:String {
        proxyClient=="party"
        ? "打开 Clash Party，进入“内核设置”，点击“重启内核”。等待节点恢复后，再回 CC Care 检查连接。CC Care 覆写的“全局启用”请保持关闭；它已关联当前订阅。重启时代理会短暂中断。"
        : "打开 Clash Verge 的“订阅”页，右键正在使用的机场订阅，选择“使用”，让它重新生成并加载配置。等待节点恢复后，再回 CC Care 检查连接。无需新建或开启全局扩展脚本。"
    }
    var proxyScriptInstruction:String {
        proxyClient=="party" ? "1. 打开 Clash Party 的覆写页面，找到 JavaScript 覆写。\n2. 在当前订阅确认这个覆写已关联并启用。\n3. 选择对应的持久 .js 文件。多个覆写会按顺序执行，最后还需核对生效配置。\n无法确认关联时，请先停在这一步。不要覆盖订阅或临时生成的配置。" : "1. 打开 Clash Verge 的订阅页面，找到当前订阅。\n2. 确认它关联的 JavaScript 脚本已启用。\n3. 选择对应的持久 .js 文件。\n无法确认关联时，请先停在这一步。不要覆盖订阅或临时生成的配置。"
    }
    func fillProxyDiscovery(_ item:ProxyClientItem?) {
        guard let item else{return}
        if socket.isEmpty && controllerURL.isEmpty {
            if item.sockets.count==1 {socket=item.sockets[0]}
            else if item.sockets.isEmpty && item.controllerURLs.count==1 {controllerURL=item.controllerURLs[0]}
        }
        associatedScript=item.associatedScript;scripts=item.scripts
        if script.isEmpty && !associatedScript.isEmpty {script=associatedScript}
    }
    func chooseProxyClient(_ id:String) {
        guard !busy,["verge","party"].contains(id) else{return}
        let changed=id != proxyClient
        proxyClient=id;proxyClientConfirmed=true
        if usesPrivateConnection {
            chooseNodeImportKind(id=="party" ? .party:.verge)
            save();return
        }
        if changed {
            if !configured {connectionDraft=ConnectionDraft();connectionSources=[];connectionNodes=[];privateConnectionPlan=nil;connectionReadContext=""}
            clashSetupPlan=nil;clashSetupContext="";clashSetupManual=false
            socket="";controllerURL="";secret="";node="";nodeProvider="";country="";script="";associatedScript="";scriptConfirmed=false;nodes=[];nodeChoices=[];nodeChoicesLoaded=false;scripts=[]
            policy="";loginURL="";deploymentChanged();profilePlanID="";profileChanges="";invalidateStatus()
            resultSummary=configured ? "已选择 \(proxyClientTitle)，尚未修改保护设置。请退出专用窗口、停止保护，再选择节点并预览保存。账号资料和设备身份保留。":"已选择 \(proxyClientTitle)。接下来读取它的节点并确认出口国家。"
        }
        fillProxyDiscovery(selectedProxyClient)
        if let index=software.firstIndex(where:{$0.id=="clash"}) {software[index]=SoftwareItem(id:"clash",title:proxyClientTitle,detail:selectedProxyClient?.installed==true ? "已找到。请保持这个客户端运行，并确认 TUN 已开启。":"尚未找到所选客户端，请重新检查安装。",ready:selectedProxyClient?.installed==true)}
        save()
    }
    func openProxyClient() {
        guard proxyClientConfirmed,let item=selectedProxyClient,item.installed,!item.appPath.isEmpty else {progress="请先检查软件并选择已安装的 Clash 客户端。";return}
        openExternal(item.appPath)
    }
    func readProxyNodes() {
        guard !busy else{return}
        guard proxyClientConfirmed else {progress="请先选择正在使用的 Clash 客户端，再读取节点。";openSetupJourney();showJourneyStep(0);return}
        let input:[String:Any]=["proxyClient":proxyClient,"socket":socket,"controllerURL":controllerURL,"secret":secret,"autoDetect":true]
        guard let bytes=try? JSONSerialization.data(withJSONObject:input),let json=String(data:bytes,encoding:.utf8) else{return}
        nodeChoices=[];nodes=[];nodeChoicesLoaded=false
        run(["desktop","nodes",json])
    }
    func consumeProxyNodes(_ json:String) {
        guard let data=json.data(using:.utf8),let value=try? JSONSerialization.jsonObject(with:data) else{return}
        if let legacy=value as? [[String:String]] {consumeNodeChoices(legacy);return}
        guard let result=value as? [String:Any],result["proxyClient"] as? String==proxyClient,let rows=result["nodes"] as? [[String:String]] else{return}
        socket=result["socket"] as? String ?? "";controllerURL=result["controllerURL"] as? String ?? ""
        consumeNodeChoices(rows);save()
    }
    func consumeBackground(_ value:[String:Any]?) {
        let recovery=value?["recovery"] as? [String:Any]
        assign(\.recoveryPhase,recovery?["phase"] as? String ?? "")
        assign(\.recoveryReasonCode,recovery?["reasonCode"] as? String ?? "")
        let nextMs=(value?["nextRecheckAt"] as? Double) ?? (recovery?["nextRecheckAt"] as? Double) ?? (recovery?["nextAttemptAt"] as? Double)
        assign(\.nextRecheckAt,nextMs.map{Date(timeIntervalSince1970:$0/1000.0)})
        assign(\.recoveryWaitReason,(value?["waitReason"] as? String) ?? (recovery?["waitReason"] as? String))
        assign(\.recoveryEvents,(recovery?["history"] as? [[String:Any]] ?? []).suffix(12).compactMap(BackgroundRecoveryEvent.init))
        let service=value?["service"] as? [String:Any]
        assign(\.backgroundLoaded,service?["loaded"] as? Bool ?? value?["serviceLoaded"] as? Bool)
        assign(\.backgroundRunning,service?["running"] as? Bool)
        assign(\.backgroundPID,service?["pid"] as? Int)
        assign(\.observedGuardPID,value?["guardPID"] as? Int ?? value?["pid"] as? Int)
        backgroundObservedAt=value == nil ? nil:(parseStatusDate(value?["observedAt"]) ?? Date())
        let transit=value?["transitRecovery"] as? [String:Any]
        assign(\.transitRecoveryPhase,transit?["phase"] as? String)
        if backgroundRouteFresh(Date()),let phase=transitRecoveryPhase,["verified","switched"].contains(phase),
           let at=transit?["at"] as? Double,at>(transitRecoveryNotified[env] ?? 0) {
            transitRecoveryNotified[env]=at
            if abs(Date().timeIntervalSince1970-at/1000)<120 {
                showToast(phase=="verified" ? "已更新中转池，固定出口 IP 验证通过":"已切换到可用中转，出口 IP 未变")
            }
        }
        refreshPresentation()
    }
    func backgroundFresh(_ date:Date)->Bool {
        !foregroundRefreshPending && configurationCanLaunch && backgroundRouteFresh(date)
    }
    func backgroundRouteFresh(_ date:Date)->Bool {
        guard backgroundLoaded==true,backgroundRunning==true,let servicePID=backgroundPID,servicePID>0,servicePID==observedGuardPID,let observed=backgroundObservedAt,date.timeIntervalSince(observed)>=0,date.timeIntervalSince(observed)<15 else{return false}
        return guardState=="ready" && guardExpires>date.timeIntervalSince1970*1000
    }
    func backgroundTitle(_ date:Date)->String {
        if proxyClientChangePending {return "设置尚未保存，保护没有切换客户端"}
        if pluginUpdatePending {return "新插件尚未保存，保护没有更换程序"}
        if backgroundFresh(date) {return "后台保护运行中"}
        if backgroundLoaded==false {return "后台保护尚未安装或启动"}
        if backgroundLoaded==true && backgroundRunning==false {return "后台保护已加载，但进程没有运行"}
        if backgroundLoaded==true && (backgroundRunning != true || backgroundPID == nil || backgroundPID != observedGuardPID) {return "暂时无法确认后台保护状态"}
        if backgroundLoaded==true {return "后台保护已加载，连接尚未通过检查"}
        return "保护状态尚未确认"
    }
    func backgroundDetail(_ date:Date)->String {
        if proxyClientChangePending {return "保护仍使用已保存的 \(savedProxyClient=="party" ? "Clash Party":"Clash Verge") 设置。请先退出专用窗口并停止保护，再保存并写入新客户端的设置。"}
        if pluginUpdatePending {return "已下载的新插件还没有保存。请退出专用窗口、停止保护，预览保存程序更改，再重新准备专用程序并写入后台设置。"}
        if backgroundFresh(date) {return dedicatedEngine ? "关闭窗口后可在菜单栏查看状态。Claude 使用 CC Care 内置 Mihomo。":"关闭窗口后可在菜单栏查看状态。请保持 \(proxyClientTitle) 的代理核心和 TUN 运行。"}
        if backgroundLoaded==false && guardState=="ready" {return "检查到可用出口，但尚未确认后台保护已持久运行。请通过设置向导写入后台设置，再点“启动保护”。"}
        if backgroundLoaded==true && backgroundRunning==false {return "后台启动设置还在，但没有运行中的进程。请点“启动保护”，不能按已加载判断保护可用。"}
        if backgroundLoaded==true && (backgroundRunning != true || backgroundPID == nil || backgroundPID != observedGuardPID) {return "尚未确认连接检查来自这个后台保护进程。请点“启动保护”重新检查；手动运行的进程不能代替后台保护。"}
        if backgroundLoaded==true && guardState=="ready" {return "状态已过期，请点“重新检查连接”。不能仅凭已加载判断保护可用。"}
        return "点“启动保护”并通过连接检查后，再使用 Claude。关闭界面不会自动启动保护，也不会恢复 DNS 或 IPv6。"
    }
}

struct ManagedExtension {
    let version:String
    let extensionPath:String
    let binary:String
    let ready:Bool
    let cached:Bool
    let preparing:Bool
    let reason:String
    let source:String
    init?(_ value:[String:Any]) {
        guard let version=value["version"] as? String,version.range(of:#"^\d+\.\d+\.\d+$"#,options:.regularExpression) != nil else{return nil}
        self.version=version;extensionPath=value["extension"] as? String ?? "";binary=value["binary"] as? String ?? ""
        ready=value["ready"] as? Bool==true && extensionPath.hasPrefix("/") && binary.hasPrefix(extensionPath+"/")
        cached=value["cached"] as? Bool ?? false;preparing=value["preparing"] as? Bool ?? false;reason=value["reason"] as? String ?? "";source=value["source"] as? String ?? ""
    }
}

extension Controller {
    func prepareManagedExtension() {if let report=managedExtension,report.ready {consumeManagedExtension(["version":report.version,"extension":report.extensionPath,"binary":report.binary,"ready":true,"source":report.source],stage:true);return};pluginInstallFailed=false;pluginInstallFraction=0;pluginInstallProgress="正在准备配套的插件与 CLI…";run(["desktop","extension-install"])}
    func consumeManagedExtension(_ value:[String:Any],stage:Bool) {
        guard let report=ManagedExtension(value) else {failed=true;pluginInstallFraction=nil;progress="插件准备结果无法确认，请重新检查。";resultSummary=progress;pluginInstallFailed=stage;return}
        managedExtension=report
        guard stage else{return}
        guard report.ready else {failed=true;pluginInstallFailed=true;pluginInstallFraction=nil;progress="安装文件还不能使用，请重新准备。";resultSummary=progress;return}
        pluginInstallFailed=false;pluginInstallFraction=nil
        let changed=extensionPath != report.extensionPath || binary != report.binary
        extensionPath=report.extensionPath;binary=report.binary
        if changed {
            invalidateStatus();deploymentChanged();profilePlanID="";profileChanges="";workflow=nil;pluginUpdatePending=configured
            if configured {storePluginDraft(report)}
        }
        pluginInstallProgress="插件与 CLI \(report.version) 安装文件已准备。"
        resultSummary=configured ? "安装文件已准备，当前保护和日常 VSCode 没有更换。请退出专用窗口、停止保护，预览保存程序更改后重新准备专用程序。":"安装文件已准备。继续向导，检查程序并准备专用程序；这一步还不代表保护已运行。"
        if let index=software.firstIndex(where:{$0.id=="plugin"}) {software[index]=SoftwareItem(id:"plugin",title:"Claude Code 专用插件",detail:"\(report.version) 安装文件已准备；下一步单独检查保护。",ready:true)}
        save()
    }
    /// Pick a .vsix the user already has (copied from another Mac). The backend accepts it only when its
    /// bytes match a built-in or approved pin, so the file's origin does not matter.
    func importExtensionFile() {
        let panel=NSOpenPanel();panel.canChooseDirectories=false;panel.canChooseFiles=true;panel.allowsMultipleSelection=false
        panel.message="选择 Claude Code 插件安装文件（.vsix）。CC Care 会和内置的校验值逐一核对，不认识的文件不会安装。"
        guard panel.runModal() == .OK,let url=panel.url else {return}
        pluginInstallFailed=false;pluginInstallFraction=0;pluginInstallProgress="正在核对并导入 \(url.lastPathComponent)…"
        run(["desktop","extension-import",url.path])
    }
    func extensionImportFinished(_ output:String) {
        pluginInstallFraction=nil
        guard let bytes=output.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let report=ManagedExtension(value),report.ready else {extensionInstallDidFail(output);return}
        pluginInstallFailed=false
        if value["containerOnly"] as? Bool == true {
            containerPanelExtension=report
            pluginInstallProgress="已导入 \(report.version)（隔离容器用的 VSCode 插件）。"
            resultSummary=isContainerBackend ? (vscodeReady ? "重新准备后，VSCode 面板会换成 \(report.version) 的界面：退出专用窗口后点「重新准备并启动…」。":"VSCode 面板现在可以准备了：点工作台的 VSCode 按钮按提示操作。"):"这个版本只用于隔离容器环境；本机原生环境继续使用 2.1.321。"
        } else {
            if report.version==managedExtension?.version || managedExtension==nil {consumeManagedExtension(value,stage:true)} else {pluginInstallProgress="已导入 \(report.version) 的安装文件。";resultSummary="当前程序没有更换。请在下方预览要使用的版本。"}
        }
        queue=[["desktop","discover"]]+(configured ? [["desktop","program-versions",env]]:[])
    }
    func downloadContainerPanel() {
        guard let v=containerPanelExtension?.version else {return}
        pluginInstallFailed=false;pluginInstallFraction=0;pluginInstallProgress="正在下载隔离容器用的插件 \(v)…"
        run(["desktop","extension-install",v])
    }
    func extensionInstallDidFail(_ diagnostic:String="",cancelled:Bool=false) {
        pluginInstallFailed=true;pluginInstallFraction=nil
        let reason=diagnostic.lowercased()
        if cancelled {pluginInstallProgress="已取消准备，可以再次点击重试。"}
        else if reason.contains("不是 cc care 认识") || reason.contains("不是插件安装包") || reason.contains("请选择插件安装文件") {pluginInstallProgress=diagnostic.trimmingCharacters(in:.whitespacesAndNewlines).components(separatedBy:"\n").last ?? diagnostic}
        else if reason.contains("已损坏或不完整") {pluginInstallProgress="这个安装文件不完整或已损坏（可能没拷完），没有安装。请重新拷贝后再导入。"}
        else if ["unable_to_get_issuer_cert","unable to get local issuer","unable_to_verify_leaf_signature","cert_has_expired","cert_not_yet_valid","self_signed_cert","depth_zero_self_signed_cert","err_tls_cert_altname_invalid","cc_download_certificate","https 证书校验"].contains(where:reason.contains) {pluginInstallProgress="下载证书验证失败，没有安装。请检查 Mac 日期和当前网络的证书；这不是超时，反复重试不会修复证书。"}
        else if reason.contains("系统信任证书") {pluginInstallProgress="无法读取系统信任证书，下载已停止。请检查 Mac 证书设置，详情中保留了具体原因。"}
        else if (reason.contains("cache") || reason.contains("缓存")) && ["corrupt","invalid","damaged","checksum","损坏","未通过","不匹配","已改变"].contains(where:reason.contains) {managedExtension=nil;pluginInstallProgress="已下载的缓存损坏。点击“重试准备”会重新下载并核对，成功后再替换旧文件。"}
        else if ["checksum","sha256","integrity","hash mismatch","完整性检查失败","校验失败"].contains(where:reason.contains) {managedExtension=nil;pluginInstallProgress="文件校验失败，没有安装。请重新准备；若再次失败，请保留详情检查来源。"}
        else if ["lock","already running","in progress","正在准备","另一操作准备","尚未结束"].contains(where:reason.contains) {pluginInstallProgress="另一次插件准备正在运行，请等待完成后再检查。"}
        else if ["network","http","download","timed out","timeout","enotfound","econn","超时","下载","网络"].contains(where:reason.contains) {pluginInstallProgress="下载没有完成，请检查网络后重试。"}
        else {pluginInstallProgress="准备没有完成，请检查网络和剩余空间后重试。"}
        progress=pluginInstallProgress;resultSummary="当前配置和日常 VSCode 没有更换。可点“重试准备”，详细原因见技术详情。"
        if cancelled {failed=false}
    }
    func storePluginDraft(_ report:ManagedExtension) {
        var drafts=defaults.dictionary(forKey:"cac.pluginDrafts.v1") as? [String:[String:String]] ?? [:]
        drafts[env]=["version":report.version,"extension":report.extensionPath,"binary":report.binary]
        defaults.set(drafts,forKey:"cac.pluginDrafts.v1")
    }
    func restorePluginDraft() {
        let draft=(defaults.dictionary(forKey:"cac.pluginDrafts.v1") as? [String:[String:String]])?[env]
        guard let draft,let version=draft["version"],version.range(of:#"^\d+\.\d+\.\d+$"#,options:.regularExpression) != nil,let path=draft["extension"],let executable=draft["binary"],path.hasPrefix("/"),executable.hasPrefix(path+"/") else {pluginUpdatePending=false;return}
        if binary==executable && extensionPath==path {clearPluginDraft();return}
        extensionPath=path;binary=executable;pluginUpdatePending=true
        resultSummary="上次准备的专用插件仍待保存。现有保护没有更换；请预览保存程序更改，再重新准备专用程序。"
    }
    func clearPluginDraft() {
        var drafts=defaults.dictionary(forKey:"cac.pluginDrafts.v1") as? [String:[String:String]] ?? [:]
        drafts.removeValue(forKey:env);defaults.set(drafts,forKey:"cac.pluginDrafts.v1");pluginUpdatePending=false
    }
    func discardPluginDraft() {clearPluginDraft();pluginInstallProgress="已取消本次程序修改，安装文件仍可供以后使用。";run(["desktop","profile",env])}
    @discardableResult func consumeExtensionEvent(_ line:String)->Bool {
        guard line.hasPrefix("CC_CARE_EVENT ") else{return false}
        let raw=String(line.dropFirst("CC_CARE_EVENT ".count))
        guard raw.utf8.count<=4096,let data=raw.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let stage=value["stage"] as? String else{return true}
        let title:String
        switch stage {
        case "retry":title="下载连接中断，正在从微软官方备用入口重新下载（第 2 次／共 2 次）"
        case "download","downloading":title="正在下载专用插件"
        case "import":title="文件已核对，是 CC Care 认识的版本，正在导入"
        case "reading":title="正在读取并核对本地安装文件"
        case "extract","extracting":title="正在解压安装文件"
        case "verify","verifying":title="正在检查版本和文件内容"
        case "cache","cached":title="正在检查已下载的安装文件"
        case "ready","complete":title="安装文件已准备，正在确认结果"
        default:title="正在准备专用插件"
        }
        if let received=value["received"] as? Double,let total=value["total"] as? Double,received.isFinite,total.isFinite,received>=0,total>0 {
            let fraction=min(1,max(0,received/total))
            pluginInstallFraction=fraction
            pluginInstallProgress=title+" · "+String(Int(fraction*100))+"%"
        } else {pluginInstallProgress=title+"…"}
        progress=pluginInstallProgress;return true
    }
}

struct ConfigurationChange:Identifiable {
    let id:String
    let title:String
    let before:String
    let after:String
}

extension Controller {
    private var changeFieldNames:[String:String] {
        ["proxyClient":"Clash 客户端","node":"出口节点","nodeProvider":"节点来源","country":"出口国家或地区","socket":"控制接口","controllerURL":"控制接口 URL","secret":"控制器密钥文件","upstream":"专用代理入口","port":"后台保护端口","binary":"Claude 程序","extension":"Claude 专用插件","script":"Clash 关联脚本","policy":"DNS 与 IPv6 策略","firefox":"Firefox 程序"]
    }
    private var currentChangeValues:[String:String] {
        Dictionary(uniqueKeysWithValues:changeFieldNames.keys.compactMap {name in fields[name].map{(name,self[keyPath:$0])}})
    }
    var configurationChanges:[ConfigurationChange] {
        guard !configurationBaseline.isEmpty else{return []}
        let order=["proxyClient","nodeProvider","node","country","binary","extension","firefox","script","policy","socket","controllerURL","secret","upstream","port"]
        let standard=order.compactMap {name -> ConfigurationChange? in
            if usesPrivateConnection && ["proxyClient","socket","controllerURL","secret","script","policy"].contains(name) {return nil}
            let before=configurationBaseline[name] ?? "",after=currentChangeValues[name] ?? ""
            guard before != after else{return nil}
            @MainActor func readable(_ text:String)->String {
                if name=="proxyClient" {return text=="party" ? "Clash Party":"Clash Verge"}
                if name=="secret" {return text.isEmpty ? "未指定":"已选择本机密钥文件"}
                if name=="nodeProvider" {return text.isEmpty ? "普通节点":text}
                return text.isEmpty ? "未指定":clean(text)
            }
            return ConfigurationChange(id:name,title:changeFieldNames[name] ?? name,before:readable(before),after:readable(after))
        }
        return standard + privateConnectionChanges
    }
    var hasConfigurationDraft:Bool {configured && !configurationChanges.isEmpty}
    var changeFlowBlocksLaunch:Bool {["prepare","deploy","reload","check"].contains(changeFlowPhase)}
    func beginChangeFlow() {openChangeFlow()}
    func openChangeFlow() {openSetupJourney(edit:true)}
    func configurationEdited() {
        deploymentChanged();profilePlanID="";profilePlanInputs=""
        guard !selectingProfile else{return}
        if hasConfigurationDraft {if changeFlowPhase=="complete" {journeyEstablished=true};setChangeFlow("draft")}
        else if configured && ["draft","review"].contains(changeFlowPhase) {let previous=changeFlowResumePhase;setChangeFlow(previous)}
        else {persistChangeFlow()}
        save()
    }
    func previewChanges() {
        guard configured,!busy else{return}
        journeyInspection=2;setChangeFlow("review");if usesPrivateConnection && privateConnectionNeedsSave {previewPrivateConnection();return};previewProfile()
    }
    /// `inPlace` keeps the current page: the one confirmed run then shows its checklist where it was started.
    func reviewBackgroundUpdate(inPlace:Bool=false) {
        guard configured,!busy else{return}
        if !inPlace {
            if page != "设置向导" {journeyReturnPage=page}
            page="设置向导"
        }
        journeyInspection=2
        guard !settingsUnsettled,!pluginUpdatePending else {
            openSetupJourney();progress="先完成当前未结束的设置，再更新保护。节点和账号会保留。";return
        }
        // Updating the runtime changes the launcher sealed into the dedicated
        // extension. Reprepare it before reviewing service deployment, even if
        // the old extension passed inspection before the update.
        deploymentChanged();setChangeFlow("prepare");resultSummary="";failed=false
        progress="先准备专用插件和启动器，再写入后台设置。不需要重新选择节点。"
    }
    var needsPluginPreparationRepair:Bool {failed && (output.lowercased().contains("protected vscode") || output.lowercased().contains("cac vscode wrapper drift"))}
    func acknowledgeClashReload() {
        guard !busy,changeFlowPhase=="reload",!hasConfigurationDraft else{return}
        setChangeFlow("check")
        progress="已记录手动重载，请检查连接。重载确认本身不代表检查通过。"
    }
    /// Lightweight transient toast for instant actions (copy, pin, discard). Never replaces errors.
    func showToast(_ message:String,icon:String="checkmark.circle.fill") {
        toastTask?.cancel()
        toastIcon=icon;toastMessage=message
        toastTask=Task { [weak self] in
            try? await Task.sleep(for:.seconds(1.8))
            guard !Task.isCancelled else{return}
            self?.toastMessage=""
        }
    }
    func discardConfigurationChanges() {
        guard !busy,!configurationBaseline.isEmpty else{return}
        for (name,value) in configurationBaseline {if let key=fields[name] {self[keyPath:key]=value}}
        connectionDraft=connectionBaseline;privateConnectionPlan=nil;connectionNodes=[]
        clearPluginDraft();profilePlanID="";profilePlanInputs="";deploymentChanged()
        if ["draft","review"].contains(changeFlowPhase) {let previous=changeFlowResumePhase;setChangeFlow(previous)}
        save();progress="已放弃未保存的修改，已保存的配置和保护设置没有撤销。"
        showToast("已放弃未保存的修改",icon:"arrow.uturn.backward.circle.fill")
    }
    func setChangeFlow(_ phase:String) {
        if ["draft","review"].contains(phase),!["","draft","review"].contains(changeFlowPhase) {changeFlowResumePhase=changeFlowPhase}
        if !["draft","review"].contains(phase) {changeFlowResumePhase=""}
        changeFlowPhase=phase;persistChangeFlow()
    }
    private func persistChangeFlow() {
        guard !env.isEmpty else{return}
        var records=defaults.dictionary(forKey:"cac.changeFlows.v1") as? [String:[String:Any]] ?? [:]
        let draft=(!configurationBaseline.isEmpty && !configurationChanges.isEmpty && !changeFlowPhase.isEmpty) ? currentChangeValues:[:]
        if changeFlowPhase.isEmpty && draft.isEmpty && !journeyEstablished {records.removeValue(forKey:env)}
        else {records[env]=["phase":changeFlowPhase,"draft":draft,"preparationFirefox":preparationFirefox,"preparationSoftware":preparationSoftware,"resumePhase":changeFlowResumePhase,"established":journeyEstablished]}
        defaults.set(records,forKey:"cac.changeFlows.v1")
    }
    private func restoreChangeFlow() {
        guard let record=(defaults.dictionary(forKey:"cac.changeFlows.v1") as? [String:[String:Any]])?[env] else{return}
        let phase=record["phase"] as? String ?? ""
        guard ["","draft","review","prepare","deploy","reload","check","complete"].contains(phase) else{return}
        changeFlowPhase=phase=="review" ? "draft":phase
        journeyEstablished=record["established"] as? Bool ?? (phase=="complete")
        if record["kind"] as? String=="change" {journeyEstablished=true}
        changeFlowResumePhase=record["resumePhase"] as? String ?? ""
        preparationFirefox=record["preparationFirefox"] as? String ?? ""
        preparationSoftware=record["preparationSoftware"] as? [String:String] ?? [:]
        let committedBinary=configurationBaseline["binary"] ?? ""
        if dedicatedEngine && ["prepare","deploy","check"].contains(phase) {
            for (name,value) in preparationSoftware where ["binary","extension","firefox"].contains(name) && value.hasPrefix("/") {
                if let key=fields[name] {self[keyPath:key]=value;configurationBaseline[name]=name=="binary" ? committedBinary:value}
            }
        }
        if ["prepare","deploy","reload","check","complete"].contains(phase),preparationFirefox.hasPrefix("/") {firefox=preparationFirefox;configurationBaseline["firefox"]=preparationFirefox}
        if let draft=record["draft"] as? [String:String],!draft.isEmpty {
            let differs=draft.contains {configurationBaseline[$0.key] != $0.value}
            if differs {
                for (name,value) in draft where changeFieldNames[name] != nil {if let key=fields[name] {self[keyPath:key]=value}}
                changeFlowPhase="draft"
            } else if ["draft","review"].contains(phase) {
                // The profile may have been written immediately before a crash. Reprepare;
                // do not infer that executable verification or deployment also succeeded.
                changeFlowPhase="prepare"
            }
        }
    }
    private func beginChangeCommand(_ args:[String]) {
        if args.prefix(2)==["desktop","profile-update-plan"],configured {setChangeFlow("review")}
        if args.prefix(2)==["desktop","ready"],changeFlowPhase=="reload" {
            // A direct retry remains guarded by runtime checks and never bypasses them.
            setChangeFlow("check")
        }
    }
    func consumeChangeResult(_ args:[String],_ text:String) {
        if args.prefix(2)==["desktop","workflow-abandon"] {clearPreparationCheck()}
        if args.prefix(2)==["privacy","requests"],let data=text.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {
            nonessentialAllowed=value["nonessentialTraffic"] as? String=="allowed"
            if value["changed"] as? Bool==true {setChangeFlow("prepare");journeyInspection=2}
            queue=[["desktop","profile",env],["desktop","dashboard",env]]
        }
        if args.prefix(2)==["desktop","profile-update-apply"] {preparationFirefox=firefox;configurationBaseline=currentChangeValues;clearPluginDraft();journeyInspection=nil;setChangeFlow("prepare")}
        if args.prefix(2)==["desktop","deployment-apply"] {setChangeFlow(dedicatedEngine ? "check":"reload")}
        if args.prefix(2)==["desktop","ready"],changeFlowPhase=="check" || changeFlowPhase=="reload" {pendingReadyCheck=true}
        if args.prefix(2)==["desktop","deployment-plan"],changeFlowPhase=="prepare" {setChangeFlow("deploy")}
    }
}

@MainActor extension Controller {
    // All entry points use this coordinator. Page selection is presentation;
    // durable workflow/journal evidence and live Guard checks decide progress.
    var activePreparation:SetupProgress? {
        if let recorded=setupEvidence?.workflow,recorded.id != workflow?.id {return recorded}
        return workflow
    }
    var hasUnfinishedPreparation:Bool {activePreparation.map{!["completed","abandoned"].contains($0.state)} ?? false}
    /// A saved change, an unfinished preparation or an interrupted write is still waiting.
    var settingsUnsettled:Bool {hasConfigurationDraft || proxyClientChangePending || hasUnfinishedPreparation || setupEvidence?.interrupted==true}
    /// Starting or rechecking protection is allowed once the programs are prepared and written.
    var protectionCanStart:Bool {configured && !settingsUnsettled && !pluginUpdatePending && !["prepare","deploy"].contains(changeFlowPhase)}
    var configurationCanLaunch:Bool {!currentEnvironmentArchived && configured && !settingsUnsettled && !changeFlowBlocksLaunch && !pluginUpdatePending && setupEvidence?.deploymentCurrent != false}
    var journeyIsFirst:Bool {!journeyEstablished}
    /// External Clash only: the write is done and the user still has to reload Clash by hand.
    var needsClashReload:Bool {changeFlowPhase=="reload"}
    var journeyNeedsAttention:Bool {!configured || settingsUnsettled || changeFlowBlocksLaunch || setupEvidence?.deploymentCurrent==false || pluginUpdatePending}
    var journeyStage:String {
        if setupEvidence?.interrupted==true {return "recover"}
        if hasConfigurationDraft || pluginUpdatePending || proxyClientChangePending {return "edit"}
        if hasUnfinishedPreparation {return "prepare"}
        if ["prepare","deploy","reload","check"].contains(changeFlowPhase) {return changeFlowPhase}
        if configured {return "complete"}
        if usesPrivateConnection {
            if !nodeReady || !endpointDNSReady {return "node"}
            return !discoveryComplete || !softwareRequirementsMet ? "software":"prepare"
        }
        if !discoveryComplete || !softwareRequirementsMet {return "software"}
        return nodeReady ? "prepare":"node"
    }
    var journeyPageIndex:Int {journeyInspection ?? journeyCurrentIndex}
    /// The step the work waits on, independent of the step being viewed.
    var journeyCurrentIndex:Int {
        switch journeyStage {case "software":return usesPrivateConnection ? 2:0;case "node","edit":return 1;case "prepare","deploy":return 2;default:return 3}
    }
    var journeyTitle:String {
        if journeyStage=="recover" {return "上次写入意外中断，需要先处理"}
        if hasConfigurationDraft {return "有修改尚未生效"}
        if !journeyNeedsAttention {return "设置已完成"}
        if backgroundNeedsUpdate,journeyStage=="prepare",!hasUnfinishedPreparation {return "CC Care 已更新，重新准备专用程序"}
        switch journeyStage {
        case "software":return usesPrivateConnection ? "准备 Claude 所需的软件":"先检查需要的软件"
        case "node":return "选择 Claude 使用的节点"
        case "prepare":return hasUnfinishedPreparation ? "继续上次未完成的设置":"准备专用程序"
        case "deploy":return dedicatedEngine ? "程序已准备，请写入后台设置":"程序已准备，请确认 Clash 改动"
        case "reload":return "配置已写入，下一步重载 Clash"
        case "check":return "最后检查连接是否生效"
        default:return "继续完成设置"
        }
    }
    var journeyDetail:String {
        if journeyStage=="recover" {return "已完成的改动有记录。先到“资料与备份”查看，处理后再继续设置。"}
        if hasConfigurationDraft {return "当前仍使用已保存的设置。查看本次改动后，再决定是否保存。"}
        switch journeyStage {
        case "software":return usesPrivateConnection ? "连接已选好。补齐下面的软件，再准备专用程序。":"安装缺少的软件。CC Care 使用独立的 Claude 配置和 Firefox 浏览器资料。"
        case "node":return usesPrivateConnection ? "选择订阅链接、Clash Verge 或 Clash Party 作为导入来源，再选一个具体节点。连接由 CC Care 内置代理负责。":"从当前 Clash 读取节点，选定一个具体节点，并确认它的出口国家或地区。"
        case "prepare":return hasUnfinishedPreparation ? "已经完成的步骤会保留。继续前会检查文件是否改变；不能直接跳过失败步骤。":(usesPrivateConnection ? "沿用刚才选好的节点，准备独立连接和专用程序。":"先让 Clash 能接收 CC Care 的连接，再准备专用程序。已有的插件安装文件会继续使用。")
        case "deploy":return "这里会列出本次要修改的内容。确认后自动备份并写入，无需复制脚本。"
        case "reload":return proxyReloadInstruction
        case "check":return dedicatedEngine ? "检查独立连接、出口节点和实际出口。时区与浏览器结果分别查看。":"检查所选节点、TUN 和实际出口。DNS、IPv6、时区与浏览器结果分别查看。"
        default:return "以后从工作台选择项目并打开。连接是否可用，以当时的检查结果为准。"
        }
    }
    var launchBlockReason:String {
        if currentEnvironmentArchived {return "这个环境已归档。先到“独立环境”恢复，再继续使用。"}
        if !configurationCanLaunch {return journeyNeedsAttention ? journeyTitle:"请先完成设置。"}
        if !projectAvailable {return project.isEmpty ? "先选择项目文件夹，再打开 Claude。":"找不到这个项目文件夹，请重新选择。"}
        if !isContainerBackend && !FileManager.default.isExecutableFile(atPath:binary) {return "找不到 Claude 程序，请检查软件。"}
        if let fix=containerVSCodeFix {return fix.title+"。"+fix.detail}
        return "找不到 VSCode，请检查软件；Claude 命令行可以单独使用。"
    }
    func openSetupJourney(edit:Bool=false,revealAdvanced:Bool=false) {
        guard !busy else{return}
        if hasConfigurationDraft {setChangeFlow("draft")}
        journeyInspection = (edit && !journeyNeedsAttention) ? 1 : (!configured && journeyCurrentIndex == 1 ? 1 : nil)
        if revealAdvanced {revealSetupAdvanced=true}
        if page != "设置向导" {journeyReturnPage=page}
        page="设置向导"
    }
    func showJourneyStep(_ index:Int) {journeyInspection=min(3,max(0,index))}
    func continueJourney() {journeyInspection=nil;if page != "设置向导" {journeyReturnPage=page};page="设置向导"}

    // MARK: Presentation-only failure classification, topology state and structured confirmations

    /// Classifies the latest failure so inline checklist rows can surface exact, context-appropriate fixes.
    /// Strictly presentation-only: never relaxes or bypasses any backend check.
    enum SetupFailureKind:Equatable {
        case certificate(node:String)
        case interfaceIssue
        case outerUnreachable(isTransit:Bool)
        case windowsOpen(hasBrowser:Bool,guardLoaded:Bool,hasContainers:Bool)
        case softwareMissing
        case generic
    }
    var setupFailureKind:SetupFailureKind {
        if let certNode=nodeCertificateFailure,!certNode.isEmpty {return .certificate(node:certNode)}
        let combined=(preparationFailureText+"\n"+guardReason+"\n"+output+"\n"+progress).lowercased()
        if privateNetworkKind=="interface-unavailable" || combined.contains("cc_engine_interface") || combined.contains("物理网络接口不可用") {
            return .interfaceIssue
        }
        if combined.contains("cc_engine_outer_unreachable") || guardReason.contains("连不上") || combined.contains("upstream closed before connection observation") {
            let hasTransit=(dedicatedEngine ? connectionBaseline.transit:connectionDraft.transit) != nil
            return .outerUnreachable(isTransit:hasTransit && (guardReason.contains("中转") || combined.contains("transit") || combined.contains("第一跳")))
        }
        let containerBlocking = combined.contains("隔离容器") || combined.contains("停止遗留容器") || combined.contains("容器终端") || combined.contains("容器 claude") || combined.contains("旧出口或时区的会话")
        let explicitGuardBlocking = combined.contains("后台仍已加载") || combined.contains("先停止原后台保护")
        let guardBlocking = explicitGuardBlocking || combined.contains("停止后台保护") || combined.contains("停止保护") || combined.contains("stop the guard") || combined.contains("stop the background")
        let browserBlocking = combined.contains("firefox") || combined.contains("专用浏览器")
        let editorBlocking = combined.contains("vscode") || combined.contains("专用窗口")
        if containerBlocking || guardBlocking || browserBlocking || editorBlocking {
            let guardLoaded = backgroundLoaded==true || ((explicitGuardBlocking || (guardBlocking && !containerBlocking)) && backgroundLoaded != false)
            return .windowsOpen(hasBrowser:browserBlocking,guardLoaded:guardLoaded,hasContainers:containerBlocking)
        }
        if !softwareReady || combined.contains("enoent") || combined.contains("缺少所需软件") || combined.contains("找不到") {
            return .softwareMissing
        }
        return .generic
    }
    /// Concise redacted error lines for inline inspection inside a failed checklist row.
    var lastErrorExcerpt:String {
        let lines=clean(output).components(separatedBy:.newlines)
            .map{$0.trimmingCharacters(in:.whitespaces)}
            .filter{!$0.isEmpty && !$0.hasPrefix("退出状态：")}
        guard !lines.isEmpty else{return clean(progress)}
        return lines.suffix(6).joined(separator:"\n")
    }
    /// Real route topology state derived strictly from live backend observations and active runs.
    func routeState(_ date:Date,hasTransit:Bool)->CareRouteState {
        let exitHop=hasTransit ? 2:1
        if let stage=setupRun {
            switch stage {
            case .vzPrepare,.strictPrepare,.stop,.save,.prepare,.deploy:return .probing(activeHop:0)
            case .start:return .probing(activeHop:exitHop)
            }
        }
        if let record=visibleSetupRun,let failed=record.failed {
            if failed == .start {
                switch setupFailureKind {
                case .interfaceIssue:return .blocked(failedHop:0)
                case .outerUnreachable(let isTransit):return .blocked(failedHop:isTransit && hasTransit ? 1:exitHop)
                default:return .blocked(failedHop:exitHop)
                }
            }
            return .blocked(failedHop:0)
        }
        let summary=protectionSummary(date)
        switch summary.kind {
        case "ready":return .live
        case "checking","recovering":
            if privateNetworkKind=="interface-unavailable" {return .blocked(failedHop:0)}
            return .probing(activeHop:exitHop)
        case "blocked":
            if privateNetworkKind=="interface-unavailable" {return .blocked(failedHop:0)}
            if hasTransit && (guardReason.contains("中转") || guardReason.lowercased().contains("transit")) {return .blocked(failedHop:1)}
            return .blocked(failedHop:exitHop)
        default:return .idle
        }
    }
    /// High-information confirmations use CareConfirmSheet instead of a narrow plain-text alert.
    var pendingUsesStructuredSheet:Bool {
        guard let args=pending else{return false}
        if args==["desktop-save-restart"] || args==["desktop-update"] || args==["desktop-transit-refresh"] || args==["desktop-dev-accel-save"] {return true}
        if args.first=="desktop-switch-stop-all" {return true}
        if args==["desktop-setup"] && dedicatedEngine {return true}
        if args.prefix(2)==["desktop","node-certificate-trust"] {return true}
        if args.first=="desktop",["vz-prepare","strict-prepare","vz-migrate-env","strict-cleanup"].contains(args.dropFirst().first ?? "") {return true}
        return false
    }
    var isAccountLoggedIn:Bool {currentAccountStatus?.maskedEmail.isEmpty == false}
    var isAccountSignedOut:Bool {["signedout","signed-out"].contains(currentAccountStatus?.state ?? "")}
    var legacyBoundWithUnverifiedSessions:Bool {
        guard let s=strictStatus else {return false}
        return !s.available && !s.context.isEmpty && s.context != "embedded-vz" && s.sessionCount > 0
    }
    var strictNeedsVZStep:Bool {
        guard isContainerBackend,!legacyBoundWithUnverifiedSessions,let s=strictStatus else {return false}
        let vz=s.vz
        guard vz.supported && vz.available else {return false}
        let boundLegacy = !s.available && !s.context.isEmpty && s.context != "embedded-vz"
        if boundLegacy {return !vz.migrationReady}
        return !s.available || (s.context == "embedded-vz" && vz.needsRebuild)
    }
    var strictNeedsImageStep:Bool {
        guard isContainerBackend,!legacyBoundWithUnverifiedSessions,let s=strictStatus else {return false}
        if strictNeedsVZStep {return true}
        return s.available && !s.containerReady
    }
    var firstSetupNeedsContainerBase:Bool {strictNeedsVZStep || strictNeedsImageStep}
    var containerBaseFullyReady:Bool {
        guard isContainerBackend else {return true}
        guard let s=strictStatus else {return false}
        let usingVZ = s.context == "embedded-vz"
        return s.available && s.containerReady && (!usingVZ || !s.vz.needsRebuild)
    }
    // MARK: One confirmed run
    func beginSetupRunRecord(stop:Bool,save:Bool=false,vzPrepare:Bool=false,strictPrepare:Bool=false) {
        setupRunAutomatic=false
        setupRunRecord=SetupRunRecord(
            environment:env,
            steps:(vzPrepare ? [.vzPrepare]:[])+(strictPrepare ? [.strictPrepare]:[])+(stop ? [.stop]:[])+(save ? [.save]:[])+[.prepare,.deploy,.start]
        )
    }
    /// The previewed connection is saved inside the run: optional VM/Linux Claude prep (first setup), stop (when running), save, prepare, write, start.
    var canSaveAndRestart:Bool {usesPrivateConnection && privateNodeReady && privatePlanIsCurrent && privateConnectionNeedsSave && !busy}
    func saveAndRestart(includeContainerBase:Bool=false) {
        guard canSaveAndRestart,let plan=privateConnectionPlan else {progress="设置已改变，请重新预览。";return}
        let needVZ = includeContainerBase && strictNeedsVZStep
        let needStrict = includeContainerBase && strictNeedsImageStep
        let stop=configured && workbenchCanStop
        setupRunSaveKind = .privateConnection
        setupResumeSaveAfterPreview=false
        beginSetupRunRecord(stop:stop,save:true,vzPrepare:needVZ,strictPrepare:needStrict)
        if needVZ {setupRun = .vzPrepare;run(["desktop","vz-prepare"])}
        else if needStrict {setupRun = .strictPrepare;run(["desktop","strict-prepare",env])}
        else if stop {setupRun = .stop;run(["guard","stop","--env",env])}
        else {saveInRun(plan.id)}
    }
    private func advanceToStopOrSaveInRun() {
        if setupRunRecord?.steps.contains(.stop) == true && configured && workbenchCanStop {
            setupRun = .stop;run(["guard","stop","--env",env])
        } else if privatePlanIsCurrent,let plan=privateConnectionPlan {
            saveInRun(plan.id)
        } else if privateNodeReady {
            // Long VM / Linux Claude download may expire the 10-min preview; re-preview seamlessly then save.
            setupResumeSaveAfterPreview=true
            setupRun = .save
            previewPrivateConnection()
        } else {
            progress="预览已过期或设置已改变，请重新预览后再保存。";setupRun=nil;setupRunRecord?.failed = .save
        }
    }
    private func saveInRun(_ id:String) {
        guard privatePlanIsCurrent,privateApplyPlanIsCurrent(id) else {progress="预览已过期或设置已改变，请重新预览后再保存。";setupRun=nil;setupRunRecord?.failed = .save;return}
        privatePreparePlanID="";setupRun = .save;run(["desktop","private-engine-apply",env,id])
    }
    /// The run shown for this environment: running, stopped at a step, or just finished.
    var visibleSetupRun:SetupRunRecord? {setupRunRecord?.environment==env ? setupRunRecord:nil}
    func dismissSetupRun() {guard setupRun==nil else{return};setupRunRecord=nil;setupRunSaveKind = .privateConnection}
    var backgroundNeedsUpdate:Bool {configured && setupEvidence?.backgroundRuntimeCurrent==false}
    /// The steps one confirmation covers, for the confirmation text and the progress row.
    var setupRunSteps:[String] {(workbenchCanStop ? ["停止保护"]:[])+[isContainerBackend ? "准备浏览器与保护":"准备专用程序","写入后台设置","启动保护并检查连接"]}
    /// Prepare, and in private mode continue through writing and starting. Never closes windows.
    func runSetupThrough() {
        guard !busy else{return}
        guard dedicatedEngine else {setup();return}
        deploymentChanged()
        setupRunSaveKind = .privateConnection
        beginSetupRunRecord(stop:workbenchCanStop)
        if workbenchCanStop {setupRun = .stop;run(["guard","stop","--env",env])}
        else if setup() {setupRun = .prepare} else {setupRunRecord?.failed = .prepare}
    }
    /// After an App update: one confirmation, then stop, prepare, write and start for this environment.
    func startBackgroundUpdate() {
        guard configured,!busy else{return}
        reviewBackgroundUpdate(inPlace:dedicatedEngine)
        guard dedicatedEngine,changeFlowPhase=="prepare",!settingsUnsettled,!pluginUpdatePending else{return}
        runSetupThrough()
    }
    /// Called when a command and its queued reads finished successfully. Each step still passes its own
    /// backend checks; a failure, refusal, cancellation or environment change ends the run.
    func continueSetupRun(after args:[String]) {
        guard let stage=setupRun else{return}
        let strictStep = stage == .vzPrepare || stage == .strictPrepare
        // Before the save step the previewed change is still a draft, and a first setup has no saved backend yet.
        let saveNext=(stage == .stop || strictStep) && setupRunRecord?.steps.contains(.save)==true
        guard dedicatedEngine || saveNext || strictStep,saveNext || strictStep || !hasConfigurationDraft,setupEvidence?.interrupted != true else {setupRun=nil;return}
        guard args.prefix(2)==["desktop","dashboard"] || stage == .start || (strictStep && args.prefix(2)==["desktop","strict-status"]) else{return}
        switch stage {
        case .vzPrepare:
            guard strictStatus?.available == true && strictStatus?.vz.needsRebuild != true else {
                progress="内置 Apple 虚拟机尚未就绪，请检查状态后重试。";setupRun=nil;return
            }
            if setupRunRecord?.steps.contains(.strictPrepare) == true && strictStatus?.containerReady != true {
                setupRun = .strictPrepare;run(["desktop","strict-prepare",env])
            } else {
                if strictStatus?.containerReady == true {
                    setupRunRecord?.steps.removeAll{$0 == .strictPrepare}
                }
                advanceToStopOrSaveInRun()
            }
        case .strictPrepare:
            guard strictStatus?.containerReady == true else {
                progress="隔离镜像或 Linux 版 Claude 尚未就绪，请检查后重试。";setupRun=nil;return
            }
            advanceToStopOrSaveInRun()
        case .stop:
            if saveNext {
                switch setupRunSaveKind {
                case .privateConnection:
                    if let id=privateConnectionPlan?.id {saveInRun(id)} else {setupRun=nil}
                case .transitRefresh:
                    applyTransitRefreshInRun()
                case .devAcceleration:
                    applyDevAccelerationInRun()
                case .backend:
                    applyBackendInRun()
                }
            }
            else if setup() {setupRun = .prepare} else {setupRun=nil;setupRunRecord?.failed = .prepare}
        case .save:
            if setup() {setupRun = .prepare} else {setupRun=nil;setupRunRecord?.failed = .prepare}
        case .prepare:
            guard changeFlowPhase=="deploy",!hasUnfinishedPreparation,!deploymentPlanID.isEmpty else{return}
            setupRun = .deploy;run(deploymentArgs(true))
        case .deploy:
            guard ["check","complete"].contains(changeFlowPhase),canContinueEnvironmentLaunch(["desktop","ready",env]) else {setupRun=nil;return}
            setupRun = .start;run(["desktop","ready",env])
        case .start:
            // Starting goes through the window check first; wait until that chain is idle.
            guard !busy else{return}
            if setupRunRecord?.readyPassed==true {
                setupRunRecord?.finished=true
                finishSpeedSetupRunIfNeeded()
                pruneStorageAfterRun()
                if isContainerBackend {refreshStrictStatusInBackground(force:true)}
                refreshAccountInBackground(force:true)
            }
            setupRun=nil
            if backendFollowUpsDue {continueBackendFollowUps()}
        }
    }
    func reconcileJourney() {
        guard let evidence=setupEvidence else{return}
        if let pending=evidence.workflow,pending.id != workflow?.id {workflow=pending}
        guard configured,!hasConfigurationDraft,evidence.interrupted != true else{return}
        if hasUnfinishedPreparation {if !["draft","review"].contains(changeFlowPhase) {setChangeFlow("prepare")};return}
        // Programs prepared by an older CC Care still seal its launcher: prepare again before writing.
        if changeFlowPhase=="prepare",evidence.preparationCurrent==true,evidence.preparationRuntimeCurrent != false,evidence.preparedBrowser==firefox,(isContainerBackend && !vscodeReady || evidence.preparedExtension==extensionPath),programsPrepared {setChangeFlow("deploy");return}
        if ["draft","review","prepare","deploy"].contains(changeFlowPhase) {return}
        if dedicatedEngine,changeFlowPhase=="check" {
            // A change is in flight; the installed files and the recorded check say how far it got.
            let prepared=programsPrepared
            if evidence.deploymentPending==true {setChangeFlow(prepared ? "deploy":"prepare");return}
            if evidence.routeConfirmed==true,evidence.deploymentPending==false,prepared {journeyEstablished=true;setChangeFlow("complete");return}
        }
        if !evidence.deploymentCurrent {
            setChangeFlow(programsPrepared ? "deploy":"prepare")
        } else if hasChecked,!programsPrepared,evidence.backgroundRuntimeCurrent != false,evidence.preparationRuntimeCurrent != false {
            // Backend reported actual drift in privacy, VSCode hardening or Firefox (e.g. after a
            // profile write or external change): never leave the UI in "complete" offering a doomed "启动保护".
            // A newer App alone is not drift: the deployed launcher keeps its own pinned release and stays
            // usable (0.19.3, 0.36.9). The workbench offers "更新并重新启动…" for that case instead.
            if changeFlowPhase.isEmpty {journeyEstablished=true}
            setChangeFlow("prepare")
        } else if changeFlowPhase.isEmpty {
            // An existing installation is not a new user. This records that
            // settings exist; it never manufactures a fresh route check.
            journeyEstablished=true;persistChangeFlow()
        }
    }
}

// A source and a name form one selection; identical names in different providers stay distinct.
struct ProxyNodeItem:Identifiable,Equatable {
    let name:String
    let provider:String
    let type:String
    var id:String {Self.selectionID(provider:provider,name:name)}
    var label:String {name+" · "+(provider.isEmpty ? "普通节点":"来源："+provider)}
    init?(_ value:[String:String]) {
        guard let name=value["name"],!name.isEmpty,!name.contains(where:{$0.isNewline || $0=="\0"}) else{return nil}
        let provider=value["provider"] ?? ""
        guard !provider.contains(where:{$0.isNewline || $0=="\0"}) else{return nil}
        self.name=name;self.provider=provider;self.type=value["type"] ?? ""
    }
    static func selectionID(provider:String,name:String)->String {
        guard let bytes=try? JSONSerialization.data(withJSONObject:[provider,name]),let value=String(data:bytes,encoding:.utf8) else{return ""}
        return value
    }
}

@MainActor extension Controller {
    var nodeSelection:String {
        get {node.isEmpty ? "":ProxyNodeItem.selectionID(provider:nodeProvider,name:node)}
        set {guard let item=nodeChoices.first(where:{$0.id==newValue}) else{return};node=item.name;nodeProvider=item.provider;configurationEdited()}
    }
    var nodeSources:[String] {[""]+Array(Set(nodeChoices.map(\.provider).filter{!$0.isEmpty})).sorted {$0.localizedStandardCompare($1) == .orderedAscending}}
    var nodeProviderSelection:String {
        get {nodeProvider}
        set {
            guard newValue != nodeProvider,nodeSources.contains(newValue) else{return}
            nodeProvider=newValue;node="";configurationEdited()
        }
    }
    var nodesInSelectedSource:[ProxyNodeItem] {nodeChoices.filter{$0.provider==nodeProvider}}
    var selectedSourceUnavailable:Bool {nodeChoicesLoaded && !nodeProvider.isEmpty && nodesInSelectedSource.isEmpty}
    var selectedNodeSource:String {nodeProvider.isEmpty ? "普通节点":"来源："+nodeProvider}
    var selectedNodeMissing:Bool {nodeChoicesLoaded && !node.isEmpty && !nodeChoices.contains{$0.name==node && $0.provider==nodeProvider}}
    func consumeNodeChoices(_ values:[[String:String]]) {
        let candidates=values.compactMap(ProxyNodeItem.init)
        let counts=Dictionary(grouping:candidates,by:\.id).mapValues(\.count)
        // Ambiguous same-source duplicates are not offered as one apparently safe choice.
        nodeChoices=candidates.filter{counts[$0.id]==1}.sorted {
            if $0.provider != $1.provider {return $0.provider.localizedStandardCompare($1.provider) == .orderedAscending}
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        nodeChoicesLoaded=true
        nodes=Array(Set(nodeChoices.map(\.name))).sorted()
        if counts.values.contains(where:{$0>1}) {progress="同一来源出现重名节点，已排除这些候选。请先在来源中使用不同名称，再重新读取。"}
        else if selectedNodeMissing {progress="已选节点没有在当前来源中找到。请确认 Clash 已重载，再重新选择；不会自动换成同名的其他节点。"}
    }
}


extension Controller {
    var currentAccountStatus:EnvironmentAccountStatus? {accountStatus?.environment==env ? accountStatus:nil}
    var accountSummary:String {currentAccountStatus?.title ?? "尚未读取本地账号"}
    var accountDisplay:String {
        if let s=currentAccountStatus {
            if !s.displayEmail.isEmpty {return s.displayEmail}
            if !s.maskedEmail.isEmpty {return s.maskedEmail}
            if s.state=="unavailable",!s.lastMaskedEmail.isEmpty {return "上次："+s.lastMaskedEmail}
            return s.title
        }
        if let saved=environmentCatalog.first(where:{$0.environment==env})?.savedAccount,!saved.isEmpty {return "记录："+saved}
        return "尚未读取"
    }
    func clearAccountInspection() {accountRevision += 1;accountAttentionRequired=false;accountStatus=nil;accountPreview=nil;isolationFindings=[];isolationChecked=false;isolationCheckedProject="";isolationSummary=""}
    func openAccountManagement() {page="Claude 与账号";claudeTab="账号与登录";refreshAccountInBackground(force:true)}
    /// The explicit 刷新账号 button: a visible foreground read.
    func inspectAccount() {guard !busy,configured else{return};accountRevision += 1;accountPreview=nil;run(["desktop","account-status",env])}
    func requestAccountLoginTerminal() {
        guard !busy,configured,!currentEnvironmentArchived else{return}
        accountPreview=nil
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"project":projectAvailable ? project:NSHomeDirectory()]),let json=String(data:bytes,encoding:.utf8) else{return}
        request(["desktop","account-login-terminal",json])
    }
    func previewAccountBinding() {guard !busy,configured else{return};accountPreview=nil;run(["desktop","account-plan",env])}
    func confirmAccountBinding() {
        guard !busy,let preview=accountPreview,preview.environment==env else{return}
        if preview.expiresAt>0 && Date().timeIntervalSince1970*1000>=preview.expiresAt {accountPreview=nil;progress="账号预览已过期，请重新检查并预览。";return}
        request(["desktop","account-apply",env,preview.id])
    }
    func inspectProjectIsolation() {
        guard !busy,configured else{return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"project":project]),let json=String(data:bytes,encoding:.utf8) else{return}
        isolationFindings=[];isolationChecked=false;isolationCheckedProject=project
        run(["desktop","isolation-audit",json])
    }
    func accountCommandFailed(_ args:[String],reason:String="") {
        if reason.lowercased().contains("cc_account_") || reason.contains("账号与此环境") || reason.contains("请先确认当前账号") {accountAttentionRequired=true;accountStatus=nil;accountPreview=nil}
        guard args.first=="desktop" else{return}
        if ["account-status","account-plan","account-apply"].contains(args.dropFirst().first ?? "") {accountStatus=nil;accountPreview=nil}
        if args.dropFirst().first=="isolation-audit" {isolationChecked=false;isolationFindings=[]}
    }
    @discardableResult func consumeAccountResult(_ args:[String],_ json:String)->Bool {
        guard args.first=="desktop",let action=args.dropFirst().first,["account-status","account-plan","account-apply","isolation-audit"].contains(action),let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else{return false}
        guard value["environment"] as? String==env else{return true}
        if action != "isolation-audit",args.dropFirst(2).first != env {return true}
        if action=="isolation-audit" {
            if let returned=value["project"] as? String,returned != project {return true}
            isolationChecked=true;isolationCheckedProject=project
            isolationSummary=value["summary"] as? String ?? (value["passed"] as? Bool==false ? "发现会影响认证或记忆隔离的配置，启动前需要处理下面的问题。":"已检查受支持的本地配置。项目文件仍由所选文件夹决定，不会自动复制或清理。")
            isolationFindings=(value["findings"] as? [[String:Any]] ?? []).enumerated().map{index,row in EnvironmentIsolationFinding(id:String(index),label:(row["label"] ?? row["code"] ?? row["kind"]) as? String ?? "需要留意的设置",detail:(row["message"] ?? row["reason"] ?? row["detail"]) as? String ?? "请检查这项共享来源。",path:row["path"] as? String ?? "")}
            return true
        }
        if action=="account-plan" {accountPreview=EnvironmentAccountPreview(value);if accountPreview==nil {progress="没有取得可确认的账号，请先重新检查。"};return true}
        accountStatus=EnvironmentAccountStatus(value);accountPreview=nil;accountAttentionRequired=false
        if action=="account-status",accountStatus != nil {accountCheckedAt[env]=Date()}
        return true
    }
}


struct ProgramVersionChoice:Identifiable {
    let version:String;let ready:Bool;let recommended:Bool;var reviewedLocally=false
    var id:String {version}
}
struct ProgramVersionRollback:Identifiable {
    let id:String;let version:String
}
struct ProgramVersionStatus {
    let environment:String;let recommended:String;let extensionVersion:String;let cliVersion:String;let paired:Bool;let reason:String
    let choices:[ProgramVersionChoice];let rollback:[ProgramVersionRollback];let blockers:[String];let serviceLoaded:Bool
    init?(_ v:[String:Any]) {
        guard let environment=v["environment"] as? String,let recommended=v["recommended"] as? String else{return nil}
        self.environment=environment;self.recommended=recommended
        let c=v["current"] as? [String:Any] ?? [:]
        extensionVersion=c["extensionVersion"] as? String ?? "尚未确认";cliVersion=c["cliVersion"] as? String ?? "尚未确认";paired=c["paired"] as? Bool==true;reason=v["reason"] as? String ?? ""
        choices=(v["available"] as? [[String:Any]] ?? []).compactMap { x in guard let version=x["version"] as? String else{return nil};return ProgramVersionChoice(version:version,ready:x["ready"] as? Bool==true,recommended:x["recommended"] as? Bool==true,reviewedLocally:x["reviewedLocally"] as? Bool==true) }
        rollback=(v["rollback"] as? [[String:Any]] ?? []).compactMap { x in guard let id=x["id"] as? String,let version=x["version"] as? String else{return nil};return ProgramVersionRollback(id:id,version:version) }
        blockers=Array(Set((v["blockers"] as? [[String:Any]] ?? []).compactMap{$0["reason"] as? String})).sorted();serviceLoaded=v["serviceLoaded"] as? Bool==true
    }
}
struct ProgramVersionPlan {
    let id:String;let environment:String;let from:String;let to:String;let rollback:Bool
    init?(_ v:[String:Any]) {guard let id=v["id"] as? String,let environment=v["environment"] as? String,let to=v["toVersion"] as? String else{return nil};self.id=id;self.environment=environment;self.to=to;from=v["fromVersion"] as? String ?? "未知";rollback=v["direction"] as? String=="rollback"}
}
extension Controller {
    var programVersionCanChange:Bool {configured && !hasConfigurationDraft && !pluginUpdatePending && !hasUnfinishedPreparation && !currentEnvironmentArchived}
    var programVersionCanRollback:Bool {configured && !hasConfigurationDraft && !pluginUpdatePending && activePreparation?.ownerRunning != true && !currentEnvironmentArchived}
    func refreshProgramVersions() {programVersionReadAttempted=true;run(["desktop","program-versions",env])}
    func previewProgramVersion(_ version:String?=nil,rollback:String?=nil) {
        guard rollback != nil ? programVersionCanRollback:programVersionCanChange else {progress="先完成或放弃当前未保存的设置，再切换程序版本；正在运行的准备需先结束。";return}
        let value=rollback.map{["rollback":$0]} ?? ["version":version ?? programVersions?.recommended ?? ""]
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let json=String(data:bytes,encoding:.utf8) else{return}
        programVersionPlan=nil;run(["desktop","program-version-plan",env,json])
    }
    func downloadProgramVersion(_ version:String) {pluginInstallFailed=false;pluginInstallProgress="正在下载插件与 CLI \(version)…";run(["desktop","extension-install",version])}
    func applyProgramVersion() {guard let plan=programVersionPlan,plan.environment==env else{return};request(["desktop","program-version-apply",env,plan.id])}
    func consumeProgramVersionResult(_ args:[String],_ raw:String) {
        guard args.first=="desktop",let action=args.dropFirst().first,["program-versions","program-version-plan","program-version-apply"].contains(action),let bytes=raw.data(using:.utf8),let v=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],v["environment"] as? String==env else{return}
        if action=="program-versions" {programVersions=ProgramVersionStatus(v)}
        if action=="program-version-plan" {programVersionPlan=ProgramVersionPlan(v);queue=[["desktop","program-versions",env]]}
        if action=="program-version-apply" {
            programPreparationAfterSave=true;programVersionPlan=nil;programVersions=nil;clearPluginDraft();workflow=nil;preparationSoftware=[:];preparationFirefox="";journeyInspection=nil
            var flows=defaults.dictionary(forKey:"cac.changeFlows.v1") as? [String:[String:Any]] ?? [:];flows.removeValue(forKey:env);defaults.set(flows,forKey:"cac.changeFlows.v1")
            changeFlowPhase="";changeFlowResumePhase="";deploymentChanged();setChangeFlow("prepare");page="设置向导"
            progress="配套版本已保存。接下来重新准备专用程序，写入后台设置，再启动保护；账号、会话和节点保留。";resultSummary=progress
            queue=[["desktop","profile",env],["desktop","program-versions",env]]
        }
    }
}
