// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package forge

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

func normalizeReorderItems(items []promptOrderItem) ([]PromptOrderItem, error) {
	if len(items) > maxPromptCards {
		return nil, errors.New("Forge reorder prompt has too many items")
	}
	result := make([]PromptOrderItem, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for index, item := range items {
		if strings.TrimSpace(item.ID) == "" || len(item.ID) > maxPromptText {
			return nil, errors.New("Forge reorder prompt has an invalid item id")
		}
		if _, duplicate := seen[item.ID]; duplicate {
			return nil, errors.New("Forge reorder prompt contains duplicate items")
		}
		seen[item.ID] = struct{}{}
		view := PromptOrderItem{ResponseID: "order:" + strconv.Itoa(index), ID: item.ID, Oracle: boundedPromptText(item.Oracle)}
		if item.Card != nil {
			identity := item.Card.Identity.view()
			view.Name = identity.Name
			view.SetCode = identity.SetCode
			view.CollectorNumber = identity.CardNumber
			view.Token = identity.Token
			if view.Name == faceDownPromptCard {
				view.Oracle = ""
			} else {
				view.AbilityText = boundedPromptText(item.AbilityText)
				view.SourceID = boundedPromptText(item.SourceID)
				view.TriggerKey = boundedPromptText(item.TriggerKey)
			}
		}
		result = append(result, view)
	}
	return result, nil
}

func reorderOutput(raw json.RawMessage, answer PromptResponse) (any, error) {
	if answer.ResponseID != "$submit" {
		return nil, errors.New("unknown reorder response")
	}
	_, input, _, err := decodePrompt(raw)
	if err != nil || input.Type != "reorder" {
		return nil, errors.New("invalid reorder prompt")
	}
	items, err := normalizeReorderItems(input.Items)
	if err != nil || len(answer.OrderedIDs) != len(items) {
		return nil, errors.New("invalid reorder item count")
	}
	ordered := make([]string, 0, len(answer.OrderedIDs))
	seen := make(map[int]struct{}, len(answer.OrderedIDs))
	for _, responseItemID := range answer.OrderedIDs {
		if !strings.HasPrefix(responseItemID, "order:") {
			return nil, errors.New("invalid reorder response id")
		}
		index, err := strconv.Atoi(strings.TrimPrefix(responseItemID, "order:"))
		if err != nil || index < 0 || index >= len(input.Items) {
			return nil, errors.New("reorder response is no longer available")
		}
		if _, duplicate := seen[index]; duplicate {
			return nil, errors.New("reorder response contains a duplicate item")
		}
		seen[index] = struct{}{}
		ordered = append(ordered, input.Items[index].ID)
	}
	output := map[string]any{"type": "reorderDecision", "orderedIds": ordered}
	if answer.Memorize {
		output["memorize"] = true
	}
	return output, nil
}
