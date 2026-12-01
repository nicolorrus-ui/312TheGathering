// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts

Popup {
    id: root
    required property var tableController
    readonly property var session: tableController.rulesSession
    readonly property var points: session.rewindPoints || []
    readonly property var status: session.rewindStatus || ({})
    readonly property bool pending: status.status === "pending"
    readonly property bool own: status.requesterSeat === tableController.localSeat
    readonly property bool available: tableController.roomConnected && !tableController.sideboarding
        && tableController.localSeat >= 0 && tableController.replayMode !== true && !session.gameOver
    readonly property var earlier: points.slice(0, -1)
    readonly property var currentPoint: points.length ? points[points.length - 1] : ({})
    readonly property bool numbered: Number(currentPoint.operation) > 1
    readonly property bool canSend: available && !submitted
    property bool submitted: false
    property string selection: ""
    property string handledStatus: ""

    function describe(point, index) {
        if (!point) return qsTr("Earlier decision")
        return qsTr("Decision %1 · Turn %2 · %3").arg(point.operation || index + 1).arg(point.turn)
            .arg(I18n.gamePhaseLabel(point.step))
    }
    function vote(action) {
        if (!canSend) return
        submitted = true
        if (action === "request" && numbered)
            tableController.wsModel.rewindRulesDecision(action, currentPoint.id, operationBox.value)
        else
            tableController.wsModel.rewindRulesDecision(action, action === "request" ? selection : status.requestId, 0)
    }
    onStatusChanged: {
        const key = status.requestId ? status.requestId + "/" + status.status : ""
        if (key === handledStatus) return
        handledStatus = key
        submitted = false
        if (available && status.status === "pending" && !opened) open()
        if (status.status === "restored" && tableController.priority
                && typeof tableController.priority.cancelYield === "function")
            tableController.priority.cancelYield(true)
    }
    onAvailableChanged: if (!available) close()
    onOpened: {
        submitted = false
        selection = earlier.length ? earlier[earlier.length - 1].id : ""
        if (numbered) operationBox.value = currentPoint.operation - 1
    }
    Connections {
        target: root.tableController.wsModel || null
        ignoreUnknownSignals: true
        function onLastErrorChanged() { root.submitted = false }
    }
    objectName: "forgeRewindDialog"
    parent: Overlay.overlay
    x: parent ? Math.round((parent.width - width) / 2) : 0
    y: parent ? Math.round((parent.height - height) / 2) : 0
    width: parent ? Math.min(Theme.size(470), parent.width - Theme.size(24)) : 0
    height: parent ? Math.min(implicitHeight, parent.height - Theme.size(24)) : 0
    modal: true
    focus: true
    padding: Theme.size(18)
    closePolicy: pending ? Popup.NoAutoClose : Popup.CloseOnEscape | Popup.CloseOnPressOutside
    background: Rectangle {
        color: Theme.surfaceElevated
        radius: Theme.radiusLarge
        border.color: Theme.borderStrong
    }
    contentItem: ColumnLayout {
        spacing: Theme.size(10)
        Text {
            textFormat: Text.PlainText
            Layout.fillWidth: true
            text: root.pending ? (root.own ? qsTr("Waiting for the other player") : qsTr("Opponent requests a rewind"))
                               : qsTr("Rewind to a decision")
            color: Theme.text
            font.pixelSize: Theme.fontSize(18)
            wrapMode: Text.WordWrap
        }
        Text {
            textFormat: Text.PlainText
            Layout.fillWidth: true
            visible: root.pending
            text: {
                const index = root.points.findIndex(p => p.id === root.status.pointId)
                return index < 0 && root.status.operation
                    ? qsTr("Operation %1").arg(root.status.operation)
                    : root.describe(root.points[index], index)
            }
            color: Theme.text
            wrapMode: Text.WordWrap
        }
        ComboBox {
            id: picker
            objectName: "forgeRewindSelection"
            Layout.fillWidth: true
            visible: !root.pending && root.earlier.length > 0
            model: root.opened && !root.pending ? root.earlier.map((p, i) => root.describe(p, i)) : []
            currentIndex: root.earlier.findIndex(p => p.id === root.selection)
            onActivated: index => {
                root.selection = root.earlier[index].id
                if (root.numbered) operationBox.value = root.earlier[index].operation
            }
        }
        RowLayout {
            visible: !root.pending && root.numbered
            Text {
                textFormat: Text.PlainText
                text: qsTr("Return to operation")
                color: Theme.text
            }
            SpinBox {
                id: operationBox
                objectName: "forgeRewindOperation"
                editable: true
                from: 1
                to: Math.max(1, Number(root.currentPoint.operation || 1) - 1)
                onValueModified: {
                    const point = root.earlier.find(p => p.operation === value)
                    root.selection = point ? point.id : ""
                }
            }
        }
        Text {
            textFormat: Text.PlainText
            Layout.fillWidth: true
            text: qsTr("Both players must agree. Cards already seen remain known.")
            color: Theme.textSecondary
            wrapMode: Text.WordWrap
        }
        Text {
            textFormat: Text.PlainText
            Layout.fillWidth: true
            visible: text.length > 0
            text: {
                switch (root.status.status) {
                case "restored": return qsTr("Decision restored.")
                case "expired": return qsTr("The game advanced and the request expired.")
                case "cancelled": return qsTr("Request cancelled.")
                case "declined": return qsTr("Request declined.")
                case "failed": return qsTr("Rewind failed. The original game continues.")
                default: return ""
                }
            }
            color: Theme.textSecondary
            wrapMode: Text.WordWrap
        }
        Flow {
            Layout.fillWidth: true
            spacing: Theme.size(6)
            AppButton {
                visible: !root.pending
                enabled: root.canSend && (root.numbered || root.earlier.some(p => p.id === root.selection))
                objectName: "forgeRequestRewind"
                text: qsTr("Request rewind")
                onClicked: root.vote("request")
            }
            AppButton {
                visible: root.pending && !root.own
                enabled: root.canSend
                objectName: "forgeAcceptRewind"
                text: qsTr("Accept rewind")
                onClicked: root.vote("accept")
            }
            AppButton {
                visible: root.pending
                enabled: root.canSend
                objectName: "forgeDeclineRewind"
                text: root.own ? qsTr("Cancel request") : qsTr("Decline")
                onClicked: root.vote(root.own ? "cancel" : "decline")
            }
            AppButton {
                visible: !root.pending
                text: qsTr("Close")
                onClicked: root.close()
            }
        }
    }
}
