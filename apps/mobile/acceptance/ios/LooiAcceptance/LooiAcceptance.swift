import XCTest

@MainActor
final class LooiAcceptance: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testCompactActualTaskAndPluginSubpages() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertLessThan(app.frame.width, 600, "Compact acceptance must run in single-column layout")
        settings.tap()

        revealNavigation("tasks", in: app)
        let list = element(app, "task-list")
        XCTAssertTrue(list.waitForExistence(timeout: 12), app.debugDescription)
        let records = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "task-record-"))
        XCTAssertTrue(records.firstMatch.waitForExistence(timeout: 12), app.debugDescription)
        let listFrame = list.frame
        let record = records.allElementsBoundByIndex.first { !listFrame.contains($0.frame) }
        XCTAssertNotNil(record, "Fixture must include a task row outside the initial viewport. \(app.debugDescription)")
        let targetRecord = record!
        let recordId = targetRecord.identifier
        reveal(targetRecord, in: list, app: app)
        let retainedFrame = targetRecord.frame
        XCTAssertTrue(targetRecord.isHittable, app.debugDescription)
        targetRecord.tap()

        let overview = element(app, "task-overview-content")
        XCTAssertTrue(overview.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(element(app, "task-tab-overview").isSelected, app.debugDescription)

        element(app, "task-tab-activity").tap()
        XCTAssertTrue(element(app, "task-activity-content").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(element(app, "task-tab-activity").isSelected, app.debugDescription)

        element(app, "task-tab-receipts").tap()
        XCTAssertTrue(element(app, "task-receipts-content").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(element(app, "task-tab-receipts").isSelected, app.debugDescription)

        element(app, "task-tab-overview").tap()
        XCTAssertTrue(overview.waitForExistence(timeout: 8), app.debugDescription)
        element(app, "task-back-list").tap()
        XCTAssertTrue(targetRecord.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertEqual(targetRecord.frame.minX, retainedFrame.minX, accuracy: 1, app.debugDescription)
        XCTAssertEqual(targetRecord.frame.minY, retainedFrame.minY, accuracy: 1, app.debugDescription)

        revealNavigation("plugins", in: app)
        let catalog = element(app, "plugin-catalog")
        XCTAssertTrue(catalog.waitForExistence(timeout: 10), app.debugDescription)
        openPlugin("codex", witness: "codex-login", catalog: catalog, app: app)
        openPlugin("vision-person-tracker", witness: "vision-companion-follow", catalog: catalog, app: app)
        openPlugin("undercover", witness: "undercover-open-lobby", catalog: catalog, app: app)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Compact task and plugin actual subpages"
        proof.lifetime = .keepAlways
        add(proof)
        print("Compact task detail and plugin subpages passed: \(recordId) \(app.frame)")
    }

    func testCompactSevenManagementSpaces() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertLessThan(app.frame.width, 600, "Compact acceptance must run in single-column layout")
        settings.tap()

        let spaces = [
            ("models", "model-index"),
            ("voice", "voice-status"),
            ("home", "home-tab-devices"),
            ("tasks", "task-list"),
            ("schedules", "schedule-tab-rules"),
            ("plugins", "plugin-catalog"),
            ("settings", "settings-appearance"),
        ]
        for (space, witness) in spaces {
            revealNavigation(space, in: app)
            XCTAssertTrue(element(app, witness).waitForExistence(timeout: 12),
                "The \(space) space did not expose its current entry. \(app.debugDescription)")
            if space == "models" {
                XCTAssertTrue(element(app, "model-provider-openai").waitForExistence(timeout: 8),
                    "The models space did not load the provider list. \(app.debugDescription)")
            }
        }

        element(app, "return-face").tap()
        XCTAssertTrue(settings.waitForExistence(timeout: 12), app.debugDescription)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Compact seven management spaces"
        proof.lifetime = .keepAlways
        add(proof)
        print("Compact seven management spaces passed at \(app.frame)")
    }

    func testCompactModelAndScheduleCore() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertLessThan(app.frame.width, 600, "Compact acceptance must run in single-column layout")
        settings.tap()

        revealNavigation("models", in: app)
        let modelProvider = element(app, "model-provider-openai")
        XCTAssertTrue(modelProvider.waitForExistence(timeout: 12), app.debugDescription)
        modelProvider.tap()
        let modelAdvanced = element(app, "model-advanced-toggle")
        XCTAssertTrue(modelAdvanced.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(modelAdvanced, app: app)
        modelAdvanced.tap()
        let modelInput = element(app, "custom-extra-model-input")
        XCTAssertTrue(modelInput.waitForExistence(timeout: 12), app.debugDescription)
        revealInBestScrollView(modelInput, app: app)
        let modelId = "acceptance-model-\(UUID().uuidString.prefix(8).lowercased())"
        modelInput.tap()
        typeSlowly(modelId, into: modelInput)
        XCTAssertEqual(modelInput.value as? String, modelId, app.debugDescription)
        dismissKeyboardByReselectingNavigation("models", in: app)
        let addModel = element(app, "add-custom-model-btn")
        XCTAssertTrue(addModel.waitForExistence(timeout: 12), app.debugDescription)
        revealInBestScrollView(addModel, app: app)
        addModel.tap()
        let modelNotice = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS %@ AND (label CONTAINS %@ OR label CONTAINS %@)",
            modelId, "已添加", "Added")).firstMatch
        XCTAssertTrue(modelNotice.waitForExistence(timeout: 6), app.debugDescription)

        revealNavigation("schedules", in: app)
        let addRule = element(app, "schedule-add-rule")
        XCTAssertTrue(addRule.waitForExistence(timeout: 12), app.debugDescription)
        revealInBestScrollView(addRule, app: app)
        addRule.tap()

        let saveRule = element(app, "schedule-save-rule")
        XCTAssertTrue(saveRule.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(saveRule, app: app)
        saveRule.tap()
        let requiredError = app.staticTexts.matching(NSPredicate(
            format: "label IN %@", ["请填写规则名称和执行指令", "Enter both rule title and prompt"])).firstMatch
        XCTAssertTrue(requiredError.waitForExistence(timeout: 8), app.debugDescription)

        let title = "Acceptance \(UUID().uuidString.prefix(6))"
        let titleField = element(app, "schedule-rule-title")
        revealInBestScrollView(titleField, app: app)
        titleField.tap()
        typeSlowly(title, into: titleField)
        dismissKeyboardByReselectingNavigation("schedules", in: app)
        let promptField = element(app, "schedule-rule-prompt")
        revealInBestScrollView(promptField, app: app)
        promptField.tap()
        typeSlowly("Summarize current LULU status", into: promptField)
        dismissKeyboardByReselectingNavigation("schedules", in: app)

        for kind in ["interval", "daily"] {
            let trigger = element(app, "schedule-kind-\(kind)")
            revealInBestScrollView(trigger, app: app)
            trigger.tap()
            XCTAssertTrue(waitForSelection(trigger, true, app: app), app.debugDescription)
        }
        let scheduleAdvanced = element(app, "schedule-advanced-toggle")
        XCTAssertTrue(scheduleAdvanced.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(scheduleAdvanced, app: app)
        scheduleAdvanced.tap()
        for kind in ["cron", "once"] {
            let trigger = element(app, "schedule-kind-\(kind)")
            revealInBestScrollView(trigger, app: app)
            trigger.tap()
            XCTAssertTrue(waitForSelection(trigger, true, app: app), app.debugDescription)
            if kind == "cron" {
                let preview = element(app, "schedule-trigger-preview")
                XCTAssertTrue(preview.waitForExistence(timeout: 8), app.debugDescription)
                XCTAssertFalse(preview.label.isEmpty, app.debugDescription)
            }
        }

        revealInBestScrollView(saveRule, app: app)
        saveRule.tap()
        let triggerDescription = element(app, "schedule-trigger-description")
        XCTAssertTrue(triggerDescription.waitForExistence(timeout: 12), app.debugDescription)
        let savedTitle = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(savedTitle.waitForExistence(timeout: 8), app.debugDescription)

        let runNow = app.buttons.matching(NSPredicate(format: "label IN %@", ["Run now", "立即运行"])).firstMatch
        let delete = app.buttons.matching(NSPredicate(format: "label IN %@", ["Delete", "删除"])).firstMatch
        XCTAssertTrue(runNow.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(delete.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(delete, app: app)
        delete.tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5), app.debugDescription)
        tapAlertButton(["Cancel", "取消"], app: app, timeout: 2)
        XCTAssertFalse(app.alerts.firstMatch.exists, app.debugDescription)
        XCTAssertTrue(triggerDescription.exists, app.debugDescription)

        element(app, "schedule-back").tap()
        element(app, "schedule-tab-quiet").tap()
        let addQuiet = element(app, "schedule-add-quiet")
        XCTAssertTrue(addQuiet.waitForExistence(timeout: 8), app.debugDescription)
        addQuiet.tap()
        XCTAssertTrue(element(app, "quiet-start").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(element(app, "quiet-end").exists, app.debugDescription)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Compact model and schedule core flow"
        proof.lifetime = .keepAlways
        add(proof)
        print("Compact model and schedule core passed at \(app.frame); model=\(modelId); rule=\(title)")
    }

    func testConfigureCompactDisplayZoom() {
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()

        func item(_ labels: [String]) -> XCUIElement {
            settings.staticTexts.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
        }
        func revealItem(_ target: XCUIElement, scroll: Bool = true) {
            for _ in 0..<8 {
                if target.exists && target.isHittable { return }
                if !scroll { break }
                settings.swipeUp(velocity: .slow)
            }
            XCTAssertTrue(target.exists && target.isHittable, settings.debugDescription)
        }

        for _ in 0..<3 { settings.swipeDown(velocity: .fast) }
        // iOS 27 把「显示缩放」移到了「设置 > 开发者 > 缩放显示」，行标题是「查看」，
        // 当前档位显示在右侧 value（默认 / 放大）。
        let developer = item(["Developer", "开发者"])
        revealItem(developer)
        developer.tap()

        let zoomRow = item(["View", "查看"])
        revealItem(zoomRow)
        let currentZoom = (zoomRow.value as? String) ?? ""
        if currentZoom.contains("更大字体") || currentZoom.contains("Larger Text") || currentZoom.contains("Zoomed") {
            print("Compact Display Zoom already applied: \(currentZoom)")
            return
        }
        zoomRow.tap()

        let zoomed = item(["Larger Text", "更大字体", "放大", "放大显示", "Zoomed"])
        revealItem(zoomed)
        if !zoomed.isSelected {
            zoomed.tap()
        }
        let done = settings.buttons.matching(NSPredicate(format: "label IN %@", ["Set", "Done", "设定", "完成"])).firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 4), settings.debugDescription)
        done.tap()

        let confirm = settings.buttons.matching(NSPredicate(format: "label IN %@ OR label BEGINSWITH %@ OR label BEGINSWITH %@",
            ["Use Zoomed", "使用放大", "使用缩放显示", "使用放大显示", "使用放大模式"], "使用放大", "使用更大字体")).firstMatch
        if confirm.waitForExistence(timeout: 4) {
            confirm.tap()
        }
        print("Applied compact Display Zoom: \(settings.frame)")
    }

    func testHomeInputErrorSubtitleAndLifecycle() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)

        let compose = element(app, "compose")
        XCTAssertTrue(compose.waitForExistence(timeout: 8), app.debugDescription)
        compose.tap()

        let input = element(app, "message-input")
        XCTAssertTrue(input.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8), app.debugDescription)
        let prompt = "Home acceptance \(UUID().uuidString.prefix(8))"
        input.typeText(prompt)
        XCTAssertEqual(input.value as? String, prompt, app.debugDescription)

        let send = element(app, "send-message")
        XCTAssertTrue(send.waitForExistence(timeout: 5), app.debugDescription)
        send.tap()

        let capsule = element(app, "subtitle-capsule")
        XCTAssertTrue(capsule.waitForExistence(timeout: 20), app.debugDescription)
        capsule.tap()

        let replyHeader = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN %@", ["LULU’s reply", "LULU 的回复"])).firstMatch
        XCTAssertTrue(replyHeader.waitForExistence(timeout: 8), app.debugDescription)
        let modelFailure = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@",
            "Configure a chat model", "配置对话模型")).firstMatch
        XCTAssertTrue(modelFailure.waitForExistence(timeout: 8), app.debugDescription)

        let close = app.buttons.matching(NSPredicate(
            format: "label IN %@", ["Close", "关闭"])).firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 5), app.debugDescription)
        close.tap()
        XCTAssertTrue(capsule.waitForExistence(timeout: 8), app.debugDescription)

        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(compose.exists, app.debugDescription)

        let wakeGuide = element(app, "wake-guide")
        if wakeGuide.waitForExistence(timeout: 4) {
            wakeGuide.tap()
            XCTAssertTrue(element(app, "voice-key").waitForExistence(timeout: 10), app.debugDescription)
            app.terminate()
            app.launch()
            XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
            XCTAssertFalse(element(app, "wake-guide").waitForExistence(timeout: 4),
                "Dismissed wake guide must stay dismissed after relaunch. \(app.debugDescription)")
        }

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Home input, failure receipt, subtitle and lifecycle"
        proof.lifetime = .keepAlways
        add(proof)
        print("Home input/error/subtitle/lifecycle passed at \(app.frame); prompt=\(prompt)")
    }

    func testWakeGuideDismissalPersistsAcrossRelaunch() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)

        let wakeGuide = element(app, "wake-guide")
        XCTAssertTrue(wakeGuide.waitForExistence(timeout: 8),
            "This test requires a clean app container so the first-run guide is visible. \(app.debugDescription)")
        wakeGuide.tap()
        XCTAssertTrue(element(app, "voice-key").waitForExistence(timeout: 10), app.debugDescription)

        app.terminate()
        app.launch()
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertFalse(element(app, "wake-guide").waitForExistence(timeout: 4),
            "Dismissed wake guide must stay dismissed after a cold launch. \(app.debugDescription)")

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Wake guide dismissal persisted after relaunch"
        proof.lifetime = .keepAlways
        add(proof)
        print("Wake guide dismissal persisted after relaunch at \(app.frame)")
    }

    /// 语音空间「服务端点」字段：默认占位、保存后持久化、清除后恢复默认。
    /// 只覆盖界面与 Vault 往返，不发起真实 WebSocket 连接。
    func testVoiceEndpointOverridePersistsAndClears() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        enterManagement(app)

        revealNavigation("voice", in: app)
        XCTAssertTrue(element(app, "voice-status").waitForExistence(timeout: 12), app.debugDescription)
        let configRow = element(app, "voice-config")
        if configRow.waitForExistence(timeout: 3) {
            revealInBestScrollView(configRow, app: app)
            configRow.tap()
        }

        let provider = element(app, "voice-provider")
        XCTAssertTrue(provider.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(provider, app: app)
        provider.tap()
        let openai = element(app, "voice-provider-openai")
        XCTAssertTrue(openai.waitForExistence(timeout: 8), app.debugDescription)
        openai.tap()
        let providerUpdated = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "OpenAI"), object: provider)
        XCTAssertEqual(XCTWaiter.wait(for: [providerUpdated], timeout: 10), .completed,
            "Selecting OpenAI did not update the voice provider. \(app.debugDescription)")
        XCTAssertTrue(waitForElementToDisappear(openai, app: app), app.debugDescription)

        let preset = element(app, "voice-preset")
        XCTAssertTrue(preset.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(preset, app: app)
        preset.tap()
        let coral = element(app, "voice-preset-openai-coral")
        XCTAssertTrue(coral.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(coral, app: app)
        coral.tap()
        let presetUpdated = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "Coral"), object: preset)
        XCTAssertEqual(XCTWaiter.wait(for: [presetUpdated], timeout: 10), .completed,
            "Selecting a voice preset did not update the preset row. \(app.debugDescription)")

        let voiceAdvanced = element(app, "voice-advanced-toggle")
        XCTAssertTrue(voiceAdvanced.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(voiceAdvanced, app: app)
        voiceAdvanced.tap()
        let field = element(app, "voice-endpoint")
        XCTAssertTrue(field.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(field, app: app)
        // 重复运行时先把上一次留下的覆盖清掉，保证起点是官方默认地址。
        let staleReset = element(app, "voice-reset-endpoint")
        if staleReset.exists {
            revealInBestScrollView(staleReset, app: app)
            staleReset.tap()
            XCTAssertTrue(waitForElementToDisappear(staleReset, app: app), app.debugDescription)
            revealInBestScrollView(field, app: app)
        }
        // 未保存覆盖地址时，输入框显示的是该服务商的官方端点。
        XCTAssertEqual(field.placeholderValue, "wss://api.openai.com/v1/realtime", app.debugDescription)

        field.tap()
        typeSlowly("ws://127.0.0.1:8765/v1", into: field)
        XCTAssertEqual(field.value as? String, "ws://127.0.0.1:8765/v1", app.debugDescription)
        dismissKeyboardByReselectingNavigation("voice", in: app)

        let save = element(app, "voice-save-endpoint")
        XCTAssertTrue(save.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(save, app: app)
        save.tap()

        // 保存后输入框变为已存值，并出现「恢复默认」。
        let reset = element(app, "voice-reset-endpoint")
        XCTAssertTrue(reset.waitForExistence(timeout: 8),
            "Saving an endpoint must expose the reset action. \(app.debugDescription)")
        revealInBestScrollView(field, app: app)
        let saved = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "ws://127.0.0.1:8765/v1"), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [saved], timeout: 10), .completed,
            "Saved endpoint did not appear in the field. \(app.debugDescription)")

        // 冷启动后仍保留，证明写进了 Vault 而不是界面局部状态。
        app.terminate()
        app.launch()
        enterManagement(app)
        revealNavigation("voice", in: app)
        let reopenedConfig = element(app, "voice-config")
        if reopenedConfig.waitForExistence(timeout: 3) {
            revealInBestScrollView(reopenedConfig, app: app)
            reopenedConfig.tap()
        }
        let reopenedAdvanced = element(app, "voice-advanced-toggle")
        XCTAssertTrue(reopenedAdvanced.waitForExistence(timeout: 8), app.debugDescription)
        revealInBestScrollView(reopenedAdvanced, app: app)
        reopenedAdvanced.tap()
        let reopened = element(app, "voice-endpoint")
        XCTAssertTrue(reopened.waitForExistence(timeout: 12), app.debugDescription)
        revealInBestScrollView(reopened, app: app)
        XCTAssertEqual(reopened.value as? String, "ws://127.0.0.1:8765/v1",
            "Endpoint override did not survive relaunch. \(app.debugDescription)")

        // 清除后回到官方默认。
        let clear = element(app, "voice-reset-endpoint")
        revealInBestScrollView(clear, app: app)
        clear.tap()
        XCTAssertTrue(waitForElementToDisappear(element(app, "voice-reset-endpoint"), app: app),
            "Resetting the endpoint must remove the reset action. \(app.debugDescription)")
        revealInBestScrollView(reopened, app: app)
        XCTAssertEqual(reopened.placeholderValue, "wss://api.openai.com/v1/realtime", app.debugDescription)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Voice endpoint override persists and clears"
        proof.lifetime = .keepAlways
        add(proof)
        print("Voice endpoint override passed at \(app.frame)")
    }

    func testPluginCatalogSearchFilterEnableDisableAndPermissionStates() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        settings.tap()
        revealNavigation("plugins", in: app)

        let catalog = element(app, "plugin-catalog")
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        let codex = element(app, "plugin-codex")
        let vision = element(app, "plugin-vision-person-tracker")
        let undercover = element(app, "plugin-undercover")
        XCTAssertTrue(codex.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(vision.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(undercover.waitForExistence(timeout: 8), app.debugDescription)

        func chooseFilter(_ id: String) {
            let row = element(app, "plugin-filter")
            XCTAssertTrue(row.waitForExistence(timeout: 5), app.debugDescription)
            row.tap()
            let option = element(app, id)
            XCTAssertTrue(option.waitForExistence(timeout: 5), app.debugDescription)
            option.tap()
            XCTAssertTrue(waitForElementToDisappear(option, app: app), app.debugDescription)
        }
        chooseFilter("plugin-filter-games_social")
        XCTAssertTrue(undercover.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(codex.waitForExistence(timeout: 2), app.debugDescription)
        XCTAssertFalse(vision.waitForExistence(timeout: 2), app.debugDescription)
        chooseFilter("plugin-filter-productivity")
        XCTAssertTrue(codex.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(undercover.waitForExistence(timeout: 2), app.debugDescription)
        XCTAssertFalse(vision.waitForExistence(timeout: 2), app.debugDescription)
        chooseFilter("plugin-filter-all")

        let search = element(app, "plugin-search")
        XCTAssertTrue(search.waitForExistence(timeout: 5), app.debugDescription)
        fillSearch(search, with: "Undercover", clear: element(app, "plugin-search-clear"), app: app)
        XCTAssertTrue(undercover.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(codex.waitForExistence(timeout: 2), app.debugDescription)
        XCTAssertFalse(vision.waitForExistence(timeout: 2), app.debugDescription)

        app.terminate()
        app.launch()
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
        revealNavigation("plugins", in: app)
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)

        openPluginDetail("undercover", witness: "undercover-open-lobby", catalog: catalog, app: app)
        let toggle = element(app, "plugin-toggle")
        XCTAssertTrue(toggle.waitForExistence(timeout: 8), app.debugDescription)
        if !switchIsOn(toggle) {
            toggle.tap()
            XCTAssertTrue(waitForSwitch(toggle, true, app: app), app.debugDescription)
        }
        toggle.tap()
        XCTAssertTrue(waitForSwitch(toggle, false, app: app), app.debugDescription)
        backToPluginCatalog(catalog: catalog, app: app)
        XCTAssertTrue(waitForLabel(undercover, containing: "Disabled", or: "已停用", app: app), app.debugDescription)

        app.terminate()
        app.launch()
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
        revealNavigation("plugins", in: app)
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(waitForLabel(undercover, containing: "Disabled", or: "已停用", app: app),
            "The disabled state must survive a cold launch. \(app.debugDescription)")
        openPluginDetail("undercover", witness: "undercover-open-lobby", catalog: catalog, app: app)
        XCTAssertTrue(waitForSwitch(toggle, false, app: app), app.debugDescription)
        toggle.tap()
        XCTAssertTrue(waitForSwitch(toggle, true, app: app), app.debugDescription)
        backToPluginCatalog(catalog: catalog, app: app)

        openPluginDetail("vision-person-tracker", witness: "vision-companion-follow", catalog: catalog, app: app)
        let cameraState = app.staticTexts.matching(NSPredicate(
            format: "label MATCHES %@", "^(Camera permission|相机权限) · (Granted|已授权|Unavailable|不可用|Not granted|未授权)$")).firstMatch
        XCTAssertTrue(cameraState.waitForExistence(timeout: 8),
            "The vision settings must expose the simulator's actual camera permission. \(app.debugDescription)")
        let cameraLabel = cameraState.label
        XCTAssertFalse(element(app, "plugin-toggle").exists, "Builtin core plugins must not expose a disable action")
        backToPluginCatalog(catalog: catalog, app: app)

        openPluginDetail("codex", witness: "codex-login", catalog: catalog, app: app)
        XCTAssertTrue(element(app, "codex-refresh").waitForExistence(timeout: 8), app.debugDescription)
        let codexToggle = element(app, "plugin-toggle")
        XCTAssertTrue(codexToggle.waitForExistence(timeout: 8), app.debugDescription)
        if !switchIsOn(codexToggle) {
            codexToggle.tap()
            XCTAssertTrue(waitForSwitch(codexToggle, true, app: app), app.debugDescription)
        }
        codexToggle.tap()
        XCTAssertTrue(waitForSwitch(codexToggle, false, app: app), app.debugDescription)
        backToPluginCatalog(catalog: catalog, app: app)
        XCTAssertTrue(waitForLabel(codex, containing: "Disabled", or: "已停用", app: app), app.debugDescription)

        app.terminate()
        app.launch()
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
        revealNavigation("plugins", in: app)
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(waitForLabel(codex, containing: "Disabled", or: "已停用", app: app),
            "Codex disabled state must survive a cold launch. \(app.debugDescription)")
        openPluginDetail("codex", witness: "codex-login", catalog: catalog, app: app)
        XCTAssertTrue(waitForSwitch(codexToggle, false, app: app), app.debugDescription)
        codexToggle.tap()
        XCTAssertTrue(waitForSwitch(codexToggle, true, app: app), app.debugDescription)
        backToPluginCatalog(catalog: catalog, app: app)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Plugin search, filters, enablement and permission state"
        proof.lifetime = .keepAlways
        add(proof)
        print("Plugin catalog and lifecycle UI passed at \(app.frame); camera=\(cameraLabel)")
    }

    func testUndercoverFiveSlotsAndStageExit() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        settings.tap()
        revealNavigation("plugins", in: app)

        let catalog = element(app, "plugin-catalog")
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        openPluginDetail("undercover", witness: "plugin-slot-settings", catalog: catalog, app: app)

        let toggle = element(app, "plugin-toggle")
        if toggle.exists, !switchIsOn(toggle) {
            toggle.tap()
            XCTAssertTrue(waitForSwitch(toggle, true, app: app), app.debugDescription)
        }

        let preset = element(app, "undercover-players-6")
        revealInApp(preset, app: app)
        preset.tap()
        XCTAssertTrue(waitForSelection(preset, true, app: app), app.debugDescription)

        let onDevice = element(app, "undercover-surface-on_device")
        revealInApp(onDevice, app: app)
        onDevice.tap()
        XCTAssertTrue(waitForSelection(onDevice, true, app: app), app.debugDescription)

        let openLobby = element(app, "undercover-open-lobby")
        revealInApp(openLobby, app: app)
        openLobby.tap()

        let capsule = element(app, "plugin-slot-stage-capsule")
        let canvas = element(app, "plugin-slot-stage-canvas")
        XCTAssertTrue(capsule.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(canvas.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(element(app, "undercover-stage-controls").waitForExistence(timeout: 8), app.debugDescription)

        let start = element(app, "undercover-start-match")
        XCTAssertTrue(start.waitForExistence(timeout: 8), app.debugDescription)
        revealInApp(start, app: app)
        start.tap()
        inspectCleanStageDiagnostic(app)

        for _ in 1...6 {
            let confirm = element(app, "undercover-deal-confirm")
            XCTAssertTrue(confirm.waitForExistence(timeout: 8), app.debugDescription)
            waitForEnabled(confirm, app: app)
            confirm.tap()
        }

        let startSpeaking = element(app, "undercover-start-speaking")
        XCTAssertTrue(startSpeaking.waitForExistence(timeout: 12), app.debugDescription)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Undercover five plugin slots with on-device dealing"
        proof.lifetime = .keepAlways
        add(proof)

        element(app, "undercover-stage-controls").tap()
        let quit = element(app, "undercover-quit-stage")
        XCTAssertTrue(quit.waitForExistence(timeout: 8), app.debugDescription)
        revealInApp(quit, app: app)
        quit.tap()
        tapAlertButton(["Quit Undercover", "退出谁是卧底"], app: app, timeout: 8)
        XCTAssertFalse(element(app, "undercover-stage").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(settings.waitForExistence(timeout: 12), app.debugDescription)
        print("Undercover five slots and stage exit passed at \(app.frame)")
    }

    func testUndercoverLanLobbyAndStageExit() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        settings.tap()
        revealNavigation("plugins", in: app)

        let catalog = element(app, "plugin-catalog")
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        openPluginDetail("undercover", witness: "plugin-slot-settings", catalog: catalog, app: app)

        let toggle = element(app, "plugin-toggle")
        if toggle.exists, !switchIsOn(toggle) {
            toggle.tap()
            XCTAssertTrue(waitForSwitch(toggle, true, app: app), app.debugDescription)
        }

        let lan = element(app, "undercover-surface-lan_companion")
        revealInApp(lan, app: app)
        lan.tap()
        XCTAssertTrue(waitForSelection(lan, true, app: app), app.debugDescription)

        let openLobby = element(app, "undercover-open-lobby")
        revealInApp(openLobby, app: app)
        openLobby.tap()

        let capsule = element(app, "plugin-slot-stage-capsule")
        let canvas = element(app, "plugin-slot-stage-canvas")
        XCTAssertTrue(capsule.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(canvas.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(element(app, "undercover-lan-qr").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(element(app, "undercover-lan-url").waitForExistence(timeout: 8), app.debugDescription)

        let start = element(app, "undercover-start-match")
        XCTAssertTrue(start.waitForExistence(timeout: 8), app.debugDescription)
        revealInApp(start, app: app)
        start.tap()

        // 没有任何手机确认时，主持人仍可用「结束发词」兜底，不能卡在 dealing。
        let finishDealing = element(app, "undercover-finish-dealing")
        XCTAssertTrue(finishDealing.waitForExistence(timeout: 8), app.debugDescription)
        finishDealing.tap()
        XCTAssertTrue(element(app, "undercover-start-speaking").waitForExistence(timeout: 8), app.debugDescription)

        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "Undercover LAN QR and dealing fallback"
        proof.lifetime = .keepAlways
        add(proof)

        element(app, "undercover-stage-controls").tap()
        let quit = element(app, "undercover-quit-stage")
        XCTAssertTrue(quit.waitForExistence(timeout: 8), app.debugDescription)
        revealInApp(quit, app: app)
        quit.tap()
        tapAlertButton(["Quit Undercover", "退出谁是卧底"], app: app, timeout: 8)
        XCTAssertFalse(element(app, "undercover-stage").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(settings.waitForExistence(timeout: 12), app.debugDescription)
        print("Undercover LAN lobby and stage exit passed at \(app.frame)")
    }

    func testInjectedStageCanvasCrashIsLocatedAndExitsStage() {
        let app = XCUIApplication(bundleIdentifier: "com.sanwoolee.lulu")
        app.launch()

        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        settings.tap()
        revealNavigation("plugins", in: app)

        let catalog = element(app, "plugin-catalog")
        XCTAssertTrue(catalog.waitForExistence(timeout: 12), app.debugDescription)
        openPluginDetail("undercover", witness: "plugin-slot-settings", catalog: catalog, app: app)

        let toggle = element(app, "plugin-toggle")
        if toggle.exists, !switchIsOn(toggle) {
            toggle.tap()
            XCTAssertTrue(waitForSwitch(toggle, true, app: app), app.debugDescription)
        }

        let openLobby = element(app, "undercover-open-lobby")
        revealInApp(openLobby, app: app)
        openLobby.tap()
        if app.alerts.firstMatch.waitForExistence(timeout: 0.8) {
            tapAlertButton(["New match", "开始新局"], app: app, timeout: 0.2)
        }

        // 舞台开启后管理区自动关闭；崩溃回执经 app-notice 展示约 3.2s，必须直接等待这条文案，
        // 先等 app-notice 会被启用插件等更早的通知抢先命中而错过崩溃文案。
        let crashText = app.staticTexts.matching(NSPredicate(format:
            "label CONTAINS %@ AND label CONTAINS %@ AND label CONTAINS %@",
            "plugin:undercover:ui.StageCanvas", "ERR_PLUGIN_STAGE_CRASH", "acceptance.plugin-slot.StageCanvas")).firstMatch
        XCTAssertTrue(crashText.waitForExistence(timeout: 10), app.debugDescription)

        let noticeProof = XCTAttachment(screenshot: app.screenshot())
        noticeProof.name = "StageCanvas crash notice with preserved stage, code and slot"
        noticeProof.lifetime = .keepAlways
        add(noticeProof)

        XCTAssertFalse(element(app, "undercover-stage").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(settings.waitForExistence(timeout: 12), app.debugDescription)

        settings.tap()
        revealNavigation("plugins", in: app)
        let persistentDiagnostics = element(app, "plugin-error-diagnostics")
        if persistentDiagnostics.waitForExistence(timeout: 6) {
            revealInBestScrollView(persistentDiagnostics, app: app)
            persistentDiagnostics.tap()
        }
        let persistentFailure = app.staticTexts.matching(NSPredicate(format:
            "label CONTAINS %@ AND label CONTAINS %@ AND label CONTAINS %@",
            "plugin:undercover:ui.StageCanvas", "ERR_PLUGIN_STAGE_CRASH", "acceptance.plugin-slot.StageCanvas")).firstMatch
        XCTAssertTrue(persistentFailure.waitForExistence(timeout: 12), app.debugDescription)

        let detailProof = XCTAttachment(screenshot: app.screenshot())
        detailProof.name = "StageCanvas crash remains locatable in plugin details after stage exit"
        detailProof.lifetime = .keepAlways
        add(detailProof)
        print("Injected StageCanvas crash located and exited stage at \(app.frame)")
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func inspectCleanStageDiagnostic(_ app: XCUIApplication) {
        let button = element(app, "undercover-stage-error-btn")
        guard button.exists else {
            print("Clean five-slot stage diagnostic: none")
            return
        }
        button.tap()
        let detail = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "[stage=")).firstMatch
        XCTAssertTrue(detail.waitForExistence(timeout: 5), app.debugDescription)
        let message = detail.label
        XCTAssertFalse(message.contains("ERR_PLUGIN_STAGE_CRASH"), message)
        XCTAssertFalse(message.contains("acceptance.plugin-slot"), message)
        XCTAssertFalse(message.contains(".StageCanvas"), message)
        XCTAssertTrue(message.contains("ERR_UNDERCOVER_SPEECH_INTERRUPTED"), message)
        XCTAssertTrue(message.contains("voice_provider_unconfigured"), message)
        print("Clean five-slot stage diagnostic: \(message)")

        let close = app.buttons.matching(NSPredicate(format: "label IN %@", ["Close", "关闭"])).firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 4), app.debugDescription)
        close.tap()
        XCTAssertFalse(detail.waitForExistence(timeout: 1), app.debugDescription)
    }

    private func revealNavigation(_ name: String, in app: XCUIApplication) {
        let target = element(app, "nav-\(name)")
        for _ in 0..<12 {
            let rail = element(app, "management-navigation")
            if target.exists, let frame = containedFrame(target, in: rail) {
                guard frame.width > 0, frame.height > 0 else { continue }
                if target.isHittable {
                    target.tap()
                    XCTAssertTrue(target.isSelected, app.debugDescription)
                    return
                }
            }
            let railFrame = rail.frame
            if railFrame.width > railFrame.height {
                target.exists && target.frame.midX < railFrame.midX
                    ? rail.swipeRight(velocity: .slow)
                    : rail.swipeLeft(velocity: .slow)
            } else {
                target.exists && target.frame.midY < railFrame.midY
                    ? rail.swipeDown(velocity: .slow)
                    : rail.swipeUp(velocity: .slow)
            }
        }
        XCTFail("Navigation item \(name) never became hittable. \(app.debugDescription)")
    }

    private func reveal(_ target: XCUIElement, in container: XCUIElement, app: XCUIApplication) {
        for _ in 0..<12 {
            let targetFrame = target.frame
            let containerFrame = container.frame
            if containerFrame.contains(targetFrame), target.isHittable {
                return
            }

            let dragUp: Bool
            if targetFrame.maxY <= containerFrame.minY {
                dragUp = false
            } else if targetFrame.minY >= containerFrame.maxY {
                dragUp = true
            } else if targetFrame.minY < containerFrame.minY {
                dragUp = false
            } else {
                dragUp = true
            }
            print("Reveal \(target.identifier): target=\(targetFrame) container=\(containerFrame) dragUp=\(dragUp)")
            let from = container.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: dragUp ? 0.82 : 0.18))
            let to = container.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: dragUp ? 0.18 : 0.82))
            from.press(forDuration: 0.1, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTFail("Target \(target.identifier) never became fully visible and hittable. \(app.debugDescription)")
    }

    private func containedFrame(_ target: XCUIElement, in container: XCUIElement) -> CGRect? {
        guard target.exists else { return nil }
        let targetFrame = target.frame
        // 竖排图标栏按比例布局时容器宽度可能是 43.7，而按钮命中框是 44；严格包含会一直失败。
        let containerFrame = container.frame.insetBy(dx: -2, dy: -2)
        guard containerFrame.contains(targetFrame) else { return nil }
        return targetFrame
    }

    private func openPlugin(_ id: String, witness: String, catalog: XCUIElement, app: XCUIApplication) {
        openPluginDetail(id, witness: witness, catalog: catalog, app: app)
        backToPluginCatalog(catalog: catalog, app: app)
    }

    private func openPluginDetail(_ id: String, witness: String, catalog: XCUIElement, app: XCUIApplication) {
        let card = element(app, "plugin-\(id)")
        XCTAssertTrue(card.waitForExistence(timeout: 8), app.debugDescription)
        reveal(card, in: catalog, app: app)
        card.tap()
        XCTAssertTrue(element(app, witness).waitForExistence(timeout: 10), app.debugDescription)
    }

    private func backToPluginCatalog(catalog: XCUIElement, app: XCUIApplication) {
        let search = element(app, "plugin-search")
        if app.frame.width >= 600 {
            XCTAssertTrue(search.waitForExistence(timeout: 8), app.debugDescription)
            XCTAssertTrue(search.isHittable, app.debugDescription)
            return
        }
        XCTAssertFalse(search.exists && search.isHittable,
            "Compact plugin detail must hide the index pane. \(app.debugDescription)")
        let backLabels = ["← Plugins", "← 插件", "← 插件列表", "Plugins", "Back to plugin list", "插件列表", "返回插件列表"]
        let back = app.buttons.matching(NSPredicate(
            format: "label IN %@ AND identifier != %@", backLabels, "nav-plugins"))
            .allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(back, app.debugDescription)
        back?.tap()
        XCTAssertTrue(catalog.waitForExistence(timeout: 8), app.debugDescription)
        let hittable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: search)
        XCTAssertEqual(XCTWaiter.wait(for: [hittable], timeout: 8), .completed, app.debugDescription)
    }

    private func waitForSelection(_ element: XCUIElement, _ selected: Bool, app: XCUIApplication) -> Bool {
        let predicate = NSPredicate(format: "selected == %@", NSNumber(value: selected))
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        return XCTWaiter.wait(for: [expectation], timeout: 12) == .completed
    }

    private func fillSearch(_ field: XCUIElement, with text: String, clear: XCUIElement, app: XCUIApplication) {
        // 模拟器硬件键盘偶发丢键（Undercover 变成 Undercover）；读回值不符时清空重打，而不是改断言放宽。
        field.tap()
        for _ in 0..<4 {
            if (field.value as? String) == text { return }
            if clear.exists { clear.tap(); field.tap() }
            field.typeText(text)
        }
        XCTFail("Search field ended as \((field.value as? String) ?? ""), expected \(text). \(app.debugDescription)")
    }

    private func switchIsOn(_ element: XCUIElement) -> Bool {
        ["1", "on", "true"].contains((element.value as? String)?.lowercased() ?? "")
    }

    private func waitForSwitch(_ element: XCUIElement, _ on: Bool, app: XCUIApplication) -> Bool {
        let values = on ? ["1", "on", "true"] : ["0", "off", "false"]
        let predicate = NSPredicate(format: "value IN %@", values)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        return XCTWaiter.wait(for: [expectation], timeout: 12) == .completed
    }

    private func waitForLabel(_ element: XCUIElement, containing first: String, or second: String, app: XCUIApplication) -> Bool {
        let predicate = NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", first, second)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        return XCTWaiter.wait(for: [expectation], timeout: 12) == .completed
    }

    private func waitForEnabled(_ element: XCUIElement, app: XCUIApplication) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 8), .completed, app.debugDescription)
    }

    private func revealInApp(_ target: XCUIElement, app: XCUIApplication) {
        for _ in 0..<12 {
            if target.exists && target.isHittable { return }
            if target.exists && target.frame.midY < app.frame.midY {
                app.swipeDown(velocity: .slow)
            } else {
                app.swipeUp(velocity: .slow)
            }
        }
        XCTFail("Target \(target.identifier) never became hittable. \(app.debugDescription)")
    }

    private func revealInBestScrollView(_ target: XCUIElement, app: XCUIApplication) {
        if target.exists && target.isHittable { return }
        let targetFrame = target.frame
        let scrolls = app.scrollViews.allElementsBoundByIndex.filter { scroll in
            guard scroll.identifier != "management-navigation" else { return false }
            let frame = scroll.frame
            return frame.width > 0 && frame.height >= 60 && frame.minX <= targetFrame.midX
                && frame.maxX >= targetFrame.midX
        }
        guard let scroll = scrolls.min(by: { first, second in
            verticalDistance(first.frame, to: targetFrame) < verticalDistance(second.frame, to: targetFrame)
        }) else {
            revealInApp(target, app: app)
            return
        }
        for _ in 0..<10 {
            if target.isHittable { return }
            let scrollFrame = scroll.frame
            let targetFrame = target.frame
            let startY: CGFloat
            let endY: CGFloat
            if targetFrame.maxY > scrollFrame.maxY {
                let distance = min(targetFrame.maxY - scrollFrame.maxY + 12, scrollFrame.height * 1.8)
                startY = scrollFrame.maxY - 8
                endY = startY - distance
            } else {
                let distance = min(scrollFrame.minY - targetFrame.minY + 12, scrollFrame.height * 1.8)
                startY = scrollFrame.minY + 8
                endY = startY + distance
            }
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: scrollFrame.midX / app.frame.width,
                dy: startY / app.frame.height))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: scrollFrame.midX / app.frame.width,
                dy: endY / app.frame.height))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.8)
        }
        XCTFail("Target \(target.identifier) never became fully visible and hittable. \(app.debugDescription)")
    }

    private func verticalDistance(_ frame: CGRect, to target: CGRect) -> CGFloat {
        if frame.maxY < target.minY { return target.minY - frame.maxY }
        if frame.minY > target.maxY { return frame.minY - target.maxY }
        return 0
    }

    private func typeSlowly(_ text: String, into field: XCUIElement) {
        for character in text {
            field.typeText(String(character))
        }
    }

    private func dismissKeyboardByReselectingNavigation(_ space: String, in app: XCUIApplication) {
        revealNavigation(space, in: app)
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"),
            object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [hidden], timeout: 5), .completed, app.debugDescription)
    }

    private func tapAlertButton(_ labels: [String], app: XCUIApplication, timeout: TimeInterval) {
        let alert = app.alerts.firstMatch
        guard alert.waitForExistence(timeout: timeout) else { return }
        let button = alert.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 4), alert.debugDescription)
        button.tap()
    }

    private func waitForElementToDisappear(_ target: XCUIElement, app: XCUIApplication) -> Bool {
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: target)
        return XCTWaiter.wait(for: [hidden], timeout: 10) == .completed
    }

    /// 从首页进入管理面板。必须点底部 Dock 左侧的连接设置；唤醒引导只会关闭引导或进入语音页。
    private func enterManagement(_ app: XCUIApplication) {
        let settings = element(app, "connection-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
    }
}
