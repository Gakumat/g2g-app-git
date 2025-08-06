// server.js - Corrected Route Order

// 1. Import all our tools
const express = require('express');
const Papa = require('papaparse');
const fs = require('fs');
const path = require('path');
const cors = require('cors'); // Import the cors package

const app = express();
const port = 3000;

// --- Enable CORS for all origins ---
// This should generally be at the top, allowing all subsequent routes to benefit
app.use(cors());

// --- DATA LOADING & GRAPH BUILDING ---
console.log("--- Starting Server ---");

let allLocations = [];
let nodeNameMap = {};
let routeInfoMap = {};
let baseTravelGraph = {}; // This will be the immutable base graph
let characterProfiles = []; // To store character data

try {
    // Load the CSV data from your /data folder
    const nodesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Nodes.csv'), 'utf8');
    let routesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Routes.csv'), 'utf8');
    const destinationsCSV = fs.readFileSync(path.join(__dirname, 'data', 'Destinations.csv'), 'utf8');
    const characterProfileCSV = fs.readFileSync(path.join(__dirname, 'data', 'CharacterProfile.csv'), 'utf8');

    const nodes = Papa.parse(nodesCSV, { header: true, skipEmptyLines: true }).data;
    const routes = Papa.parse(routesCSV, { header: true, skipEmptyLines: true }).data;
    const destinations = Papa.parse(destinationsCSV, { header: true, skipEmptyLines: true }).data;
    characterProfiles = Papa.parse(characterProfileCSV, { header: true, skipEmptyLines: true }).data;
    
    // ** AUTOCOMPLETE LOGIC **
    const locationMap = new Map();
    nodes.forEach(node => {
        if (node.NodeID && node.NodeName) {
            const id = node.NodeID.trim();
            const name = node.NodeName.trim();
            if (!locationMap.has(id)) {
                locationMap.set(id, { id, name });
            }
            nodeNameMap[id] = name;
        }
    });
    destinations.forEach(dest => {
        if (dest.DestinationID && (dest.DesitnationName || dest.DestinationName)) {
            const id = dest.DestinationID.trim();
            const name = (dest.DesitnationName || dest.DestinationName).trim();
            if (!locationMap.has(id)) {
                locationMap.set(id, { id, name });
            }
            if (!nodeNameMap[id]) {
                nodeNameMap[id] = name;
            }
        }
    });
    allLocations = Array.from(locationMap.values());
    console.log(`Loaded ${allLocations.length} unique locations for autocomplete.`);
    console.log(`Loaded ${characterProfiles.length} character profiles.`);

    // 3. Build the Base Travel Graph (Immutable)
    nodes.forEach(node => {
        if (node.NodeID) baseTravelGraph[node.NodeID.trim()] = {};
    });

    routes.forEach(route => {
        const start = (route.NodeID || route.StartNodeID)?.trim();
        const end = (route.DestinationID || route.EndNodeID)?.trim();
        const weight = parseInt(route.PassiveTime_Secs || 0) + parseInt(route.ActiveTime_Secs || 0);

        if (start && end && typeof baseTravelGraph[start] !== 'undefined' && typeof baseTravelGraph[end] !== 'undefined' && !isNaN(weight)) {
            baseTravelGraph[start][end] = weight;
            routeInfoMap[`${start}-${end}`] = route;
        } else {
            if (!start || !end) {
                // console.warn(`Skipping route due to missing Start/End NodeID: ${JSON.stringify(route)}`);
            } else if (typeof baseTravelGraph[start] === 'undefined') {
                console.warn(`Skipping route: Start node '${start}' not found in Nodes.csv. Route: ${JSON.stringify(route)}`);
            } else if (typeof baseTravelGraph[end] === 'undefined') {
                console.warn(`Skipping route: Destination node '${end}' not found in Nodes.csv. Route: ${JSON.stringify(route)}`);
            } else if (isNaN(weight)) {
                console.warn(`Skipping route due to invalid time values: ${JSON.stringify(route)}`);
            }
        }
    });
    console.log("Base travel graph built successfully.");

    // --- NEW: Function to find all simple paths using DFS ---
    function findAllPathsDFS(graph, start, end, path = [], allPaths = []) {
        path = path.concat([start]); // Add current node to path

        if (start === end) {
            allPaths.push(path); // Found a path
            return allPaths;
        }

        if (!graph[start]) {
            return allPaths; // Node not in graph
        }

        for (const neighborId in graph[start]) {
            if (graph[start].hasOwnProperty(neighborId)) { // Ensure it's not a prototype property
                if (!path.includes(neighborId)) { // Avoid cycles for simple paths
                    findAllPathsDFS(graph, neighborId, end, path, allPaths);
                }
            }
        }
        return allPaths;
    }

    // 4. Define API Endpoints FIRST
    app.get('/api/locations', (req, res) => {
        res.json(allLocations);
    });

    app.get('/api/characters', (req, res) => {
        res.json(characterProfiles.map(char => ({ id: char.ProfileID, name: char.ProfileName })));
    });

    app.get('/api/route', (req, res) => {
        const { startNode, endNode, characterProfileId } = req.query;
        
        // Validate inputs
        if (!nodeNameMap[startNode]) {
            return res.status(400).json({ error: `Start location '${startNode}' not recognized. Please select from the autocomplete suggestions.` });
        }
        if (!nodeNameMap[endNode]) {
            return res.status(400).json({ error: `End location '${endNode}' not recognized. Please select from the autocomplete suggestions.` });
        }

        const selectedCharacter = characterProfiles.find(char => char.ProfileID === characterProfileId);
        if (!selectedCharacter) {
            console.warn(`Character profile '${characterProfileId}' not found. Proceeding without character-specific filters/teleports.`);
        }

        // --- Build a character-specific graph for this request ---
        let currentTravelGraph = {};
        // Initialize nodes in the currentTravelGraph
        Object.keys(baseTravelGraph).forEach(node => {
            currentTravelGraph[node] = {};
        });

        // Add base routes, applying character filters
        routes.forEach(route => {
            const start = (route.NodeID || route.StartNodeID)?.trim();
            const end = (route.DestinationID || route.EndNodeID)?.trim();
            const weight = parseInt(route.PassiveTime_Secs || 0) + parseInt(route.ActiveTime_Secs || 0);

            if (start && end && typeof currentTravelGraph[start] !== 'undefined' && typeof currentTravelGraph[end] !== 'undefined' && !isNaN(weight)) {
                // Check class requirement
                const requiredClass = route.Requires_Class?.trim();
                if (selectedCharacter && requiredClass && requiredClass !== '' && selectedCharacter.Class !== requiredClass) {
                    return; // Skip this route if character doesn't meet class requirement
                }
                // TODO: Add Requires_Item check if CharacterProfile.csv gets item data
                
                currentTravelGraph[start][end] = weight; // Add edge to character-specific graph
            }
        });

        // Add character-specific teleports (always available if character has them)
        if (selectedCharacter) {
            // Hearthstone
            if (selectedCharacter.HearthstoneNodeID && nodeNameMap[selectedCharacter.HearthstoneNodeID]) {
                const hsNode = selectedCharacter.HearthstoneNodeID;
                allLocations.forEach(loc => {
                    if (loc.id !== hsNode && currentTravelGraph[loc.id] && currentTravelGraph[hsNode]) { // Ensure both nodes exist in the graph
                        currentTravelGraph[loc.id][hsNode] = 1; // Very low time cost for teleport
                        routeInfoMap[`${loc.id}-${hsNode}`] = { // Store dynamic route info
                            Method: 'Hearthstone',
                            PassiveTime_Secs: '1', ActiveTime_Secs: '0', GoldCost: '0',
                            Requires_Class: '', Requires_Item: '',
                            Notes: `Hearthstone to ${nodeNameMap[hsNode]}`
                        };
                    }
                });
            }
            // Garrison Hearthstone
            if (selectedCharacter.HasGarrisonHS === 'TRUE' && nodeNameMap['GARRISON01']) {
                const garrisonNode = 'GARRISON01';
                allLocations.forEach(loc => {
                    if (loc.id !== garrisonNode && currentTravelGraph[loc.id] && currentTravelGraph[garrisonNode]) {
                        currentTravelGraph[loc.id][garrisonNode] = 1;
                        routeInfoMap[`${loc.id}-${garrisonNode}`] = {
                            Method: 'Garrison Hearthstone',
                            PassiveTime_Secs: '1', ActiveTime_Secs: '0', GoldCost: '0',
                            Requires_Class: '', Requires_Item: '',
                            Notes: `Garrison Hearthstone to Garrison`
                        };
                    }
                });
            }
            // Dalaran Hearthstone (Broken Isles)
            if (selectedCharacter.HasDalaranHS === 'TRUE' && nodeNameMap['DALL01']) {
                const dalaranNode = 'DALL01';
                allLocations.forEach(loc => {
                    if (loc.id !== dalaranNode && currentTravelGraph[loc.id] && currentTravelGraph[dalaranNode]) {
                        currentTravelGraph[loc.id][dalaranNode] = 1;
                        routeInfoMap[`${loc.id}-${dalaranNode}`] = {
                            Method: 'Dalaran Hearthstone',
                            PassiveTime_Secs: '1', ActiveTime_Secs: '0', GoldCost: '0',
                            Requires_Class: '', Requires_Item: '',
                            Notes: `Dalaran Hearthstone to Broken Isles Dalaran`
                        };
                    }
                });
            }
            // Argent Tabard (Teleports to ICC_FP01)
            if (selectedCharacter.HasArgentTabard === 'TRUE' && nodeNameMap['ICC_FP01']) {
                const iccNode = 'ICC_FP01';
                allLocations.forEach(loc => {
                    if (loc.id !== iccNode && currentTravelGraph[loc.id] && currentTravelGraph[iccNode]) {
                        currentTravelGraph[loc.id][iccNode] = 1;
                        routeInfoMap[`${loc.id}-${iccNode}`] = {
                            Method: 'Argent Tabard',
                            PassiveTime_Secs: '1', ActiveTime_Secs: '0', GoldCost: '0',
                            Requires_Class: '', Requires_Item: '',
                            Notes: `Argent Tabard to Argent Vanguard (ICC)`
                        };
                    }
                });
            }
        }
        // --- End character-specific graph building ---

        let allFoundPaths = [];
        try {
            // Use the new DFS function to find all simple paths
            allFoundPaths = findAllPathsDFS(currentTravelGraph, startNode, endNode);
            console.log(`Found ${allFoundPaths.length} raw paths.`);
        } catch(e) {
            console.error(`CRITICAL: Pathfinding failed for ${startNode} (${nodeNameMap[startNode]}) to ${endNode} (${nodeNameMap[endNode]}):`, e.message);
            return res.status(404).json({ error: `No path could be found from ${nodeNameMap[startNode] || startNode} to ${nodeNameMap[endNode] || endNode}. Reason: ${e.message}. Please check your data files.` });
        }
        
        if (allFoundPaths.length === 0) {
            return res.status(404).json({ error: `No routes found from ${nodeNameMap[startNode] || startNode} to ${nodeNameMap[endNode] || endNode}. Try expanding your data or selecting a different character.` });
        }

        let processedPaths = [];
        const uniquePathStrings = new Set(); // To store stringified paths for uniqueness

        for (const pathIds of allFoundPaths) {
            let totalTime = 0, totalCost = 0, totalActiveTime = 0, loadingScreens = 0;
            const methods = new Set();
            let isValidPath = true; // Flag to check if all segments have info

            for (let j = 0; j < pathIds.length - 1; j++) {
                const u = pathIds[j];
                const v = pathIds[j+1];
                const routeKey = `${u}-${v}`;
                const routeInfo = routeInfoMap[routeKey]; // Get info from the global map

                if(routeInfo) {
                    const activeTime = parseInt(routeInfo.ActiveTime_Secs || 0);
                    const passiveTime = parseInt(routeInfo.PassiveTime_Secs || 0);
                    totalActiveTime += activeTime;
                    totalTime += activeTime + passiveTime;
                    totalCost += parseInt(routeInfo.GoldCost || 0);
                    const method = routeInfo.Method.trim();
                    methods.add(method);
                    if (['Static Portal', 'Boat', 'Zeppelin', 'Hearthstone', 'Garrison Hearthstone', 'Dalaran Hearthstone', 'Argent Tabard'].includes(method)) {
                        loadingScreens++;
                    }
                } else {
                    // This handles dynamically added routes (like hearthstones) which don't have full routeInfo in the map
                    // We know their weight is 1, cost 0, active 0, passive 1.
                    // This assumes any edge with weight 1 is a dynamic teleport.
                    if (currentTravelGraph[u] && currentTravelGraph[u][v] === 1) {
                        const dynamicMethod = 'Teleport (Character Ability)'; // More descriptive
                        totalActiveTime += 0;
                        totalTime += 1; // Represents minimal time for a teleport
                        totalCost += 0;
                        methods.add(dynamicMethod);
                        loadingScreens++; 
                    } else {
                        // If no routeInfo and not a dynamic teleport, something is wrong with the graph construction
                        console.warn(`Path segment ${u}-${v} has no routeInfo and is not a dynamic teleport. Skipping path.`);
                        isValidPath = false; // Mark path as invalid
                        break; // Exit inner loop
                    }
                }
            }

            if (isValidPath) {
                const bestScore = totalTime + (loadingScreens * 30);
                const pathNames = pathIds.map(id => nodeNameMap[id] || id);
                const pathString = JSON.stringify(pathNames); // Use stringified path for uniqueness check

                if (!uniquePathStrings.has(pathString)) {
                    uniquePathStrings.add(pathString);
                    processedPaths.push({
                        path: pathNames,
                        totalTime, totalCost, totalActiveTime, loadingScreens, bestScore,
                        methods: Array.from(methods)
                    });
                }
            }
        }
        
        processedPaths.sort((a, b) => a.bestScore - b.bestScore);
        res.json({ routes: processedPaths });
    });

} catch (error) {
    console.error("CRITICAL SERVER STARTUP ERROR:", error);
    process.exit(1); // Exit if initial data loading or graph building fails
}

// 5. Serve the Frontend
// IMPORTANT: Define static file serving AFTER all API routes
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'g2g-full-app.html'));
});
app.use(express.static(path.join(__dirname)));

app.listen(port, () => {
    console.log(`Gadgetzan2Grimrail server listening at http://localhost:${port}`);
});
