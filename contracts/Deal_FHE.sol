pragma solidity ^0.8.24;
import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract DealOrNoDealFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosed();
    error BatchFull();
    error InvalidBatch();
    error StaleWrite();
    error InvalidState();
    error ReplayDetected();
    error DecryptionFailed();

    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused();
    event Unpaused();
    event CooldownUpdated(uint256 newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event CaseSubmitted(address indexed player, uint256 indexed batchId, uint256 caseId);
    event BankOfferRequested(uint256 indexed requestId, uint256 indexed batchId);
    event BankOfferDecrypted(uint256 indexed requestId, uint256 indexed batchId, uint32 offer);
    event GameCleared(uint256 indexed batchId, uint32 totalValue);

    struct Case {
        euint32 value;
        bool revealed;
    }

    struct Batch {
        uint256 id;
        uint256 modelVersion;
        uint256 caseCount;
        uint256 maxCases;
        bool closed;
        mapping(uint256 => Case) cases;
        euint32 totalEncryptedValue;
    }

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastActionAt;
    uint256 public currentBatchId;
    uint256 public modelVersion;
    mapping(uint256 => Batch) public batches;
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier respectCooldown() {
        if (block.timestamp < lastActionAt[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastActionAt[msg.sender] = block.timestamp;
        _;
    }

    constructor() {
        owner = msg.sender;
        providers[owner] = true;
        cooldownSeconds = 30;
        currentBatchId = 1;
        modelVersion = 1;
        _openNewBatch();
    }

    function addProvider(address provider) external onlyOwner {
        providers[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        providers[provider] = false;
        emit ProviderRemoved(provider);
    }

    function setCooldown(uint256 newCooldown) external onlyOwner {
        cooldownSeconds = newCooldown;
        emit CooldownUpdated(newCooldown);
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit Paused();
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused();
    }

    function openNewBatch() external onlyOwner {
        _openNewBatch();
    }

    function closeBatch() external onlyOwner {
        _closeCurrentBatch();
    }

    function submitCase(
        uint256 caseId,
        euint32 encryptedValue
    ) external onlyProvider whenNotPaused respectCooldown {
        Batch storage batch = batches[currentBatchId];
        if (batch.closed) revert BatchClosed();
        if (batch.caseCount >= batch.maxCases) revert BatchFull();

        _requireInitialized(encryptedValue, "Case value not initialized");

        batch.cases[caseId] = Case({ value: encryptedValue, revealed: false });
        batch.caseCount++;

        // Update encrypted total value
        if (!FHE.isInitialized(batch.totalEncryptedValue)) {
            batch.totalEncryptedValue = FHE.asEuint32(0);
        }
        batch.totalEncryptedValue = FHE.add(batch.totalEncryptedValue, encryptedValue);

        emit CaseSubmitted(msg.sender, currentBatchId, caseId);
    }

    function revealCase(uint256 caseId) external onlyProvider whenNotPaused {
        Batch storage batch = batches[currentBatchId];
        if (batch.closed) revert BatchClosed();
        Case storage c = batch.cases[caseId];
        if (c.revealed) revert InvalidState("Case already revealed");
        c.revealed = true;
    }

    function requestBankOffer() external onlyProvider whenNotPaused respectCooldown {
        Batch storage batch = batches[currentBatchId];
        if (batch.closed) revert BatchClosed();

        euint32 memory expectedValue = _computeExpectedValue(batch);
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(expectedValue);

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.handleBankOfferDecrypted.selector);

        decryptionContexts[requestId] = DecryptionContext({
            batchId: currentBatchId,
            stateHash: stateHash,
            processed: false
        });

        emit BankOfferRequested(requestId, currentBatchId);
    }

    function handleBankOfferDecrypted(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        if (decryptionContexts[requestId].processed) revert ReplayDetected();
        DecryptionContext storage ctx = decryptionContexts[requestId];

        Batch storage batch = batches[ctx.batchId];
        euint32 memory expectedValue = _computeExpectedValue(batch);
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(expectedValue);

        bytes32 currHash = _hashCiphertexts(cts);
        if (currHash != ctx.stateHash) revert InvalidState("State hash mismatch");

        try FHE.checkSignatures(requestId, cleartexts, proof) {
            uint32 offer = abi.decode(cleartexts, (uint32));
            ctx.processed = true;
            emit BankOfferDecrypted(requestId, ctx.batchId, offer);
        } catch {
            revert DecryptionFailed();
        }
    }

    function clearBatch(uint256 batchId) external onlyOwner {
        Batch storage batch = batches[batchId];
        if (!batch.closed) revert InvalidBatch();

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(batch.totalEncryptedValue);
        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.handleClearBatchDecrypted.selector);

        decryptionContexts[requestId] = DecryptionContext({
            batchId: batchId,
            stateHash: stateHash,
            processed: false
        });
    }

    function handleClearBatchDecrypted(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        if (decryptionContexts[requestId].processed) revert ReplayDetected();
        DecryptionContext storage ctx = decryptionContexts[requestId];

        Batch storage batch = batches[ctx.batchId];
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(batch.totalEncryptedValue);

        bytes32 currHash = _hashCiphertexts(cts);
        if (currHash != ctx.stateHash) revert InvalidState("State hash mismatch");

        try FHE.checkSignatures(requestId, cleartexts, proof) {
            uint32 totalValue = abi.decode(cleartexts, (uint32));
            ctx.processed = true;
            emit GameCleared(ctx.batchId, totalValue);
        } catch {
            revert DecryptionFailed();
        }
    }

    function _openNewBatch() private {
        currentBatchId++;
        Batch storage newBatch = batches[currentBatchId];
        newBatch.id = currentBatchId;
        newBatch.modelVersion = modelVersion;
        newBatch.caseCount = 0;
        newBatch.maxCases = 26;
        newBatch.closed = false;
        newBatch.totalEncryptedValue = FHE.asEuint32(0);

        emit BatchOpened(currentBatchId);
    }

    function _closeCurrentBatch() private {
        Batch storage batch = batches[currentBatchId];
        batch.closed = true;
        emit BatchClosed(currentBatchId);
    }

    function _computeExpectedValue(Batch storage batch) private view returns (euint32 memory) {
        euint32 memory total = batch.totalEncryptedValue;
        uint256 revealedCount = 0;
        euint32 memory revealedSum = FHE.asEuint32(0);

        for (uint256 i = 0; i < batch.caseCount; i++) {
            Case storage c = batch.cases[i];
            if (c.revealed) {
                revealedSum = FHE.add(revealedSum, c.value);
                revealedCount++;
            }
        }

        uint256 remaining = batch.caseCount - revealedCount;
        euint32 memory remainingSum = FHE.sub(total, revealedSum);
        euint32 memory expectedValue = remaining > 0 ? FHE.div(remainingSum, FHE.asEuint32(remaining)) : FHE.asEuint32(0);

        return expectedValue;
    }

    function _hashCiphertexts(bytes32[] memory cts) private view returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 x) private view returns (euint32) {
        if (!FHE.isInitialized(x)) {
            return FHE.asEuint32(0);
        }
        return x;
    }

    function _requireInitialized(euint32 x, string memory tag) private view {
        if (!FHE.isInitialized(x)) {
            revert InvalidState(string.concat(tag, " not initialized"));
        }
    }
}